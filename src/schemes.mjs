// src/schemes.mjs — 五种分片方案。依赖 hash.mjs（叶子），不依赖分析层。
//
// 判据统一为 locateIdx(key) → nodes 下标。所有方案都必须满足：
//   · 纯函数：同一 (nodes, params, seed, key) 永远同一结果
//   · 确定性：不读时间、不读随机数
//   · 不依赖键的出现顺序（否则迁移量统计会变成「顺序的函数」）

import { hash32, hash64, RING_SPACE, U64_MASK } from './hash.mjs';

export const SCHEME_TYPES = ['modulo', 'ring', 'rendezvous', 'jump', 'maglev'];

export const SCHEME_INFO = {
  modulo: {
    label: '取模 hash % N',
    blurb: '最常见的写法，也是唯一在扩容时几乎全量搬迁的方案',
    supports: { addTail: true, removeAny: true, insertAny: true },
  },
  ring: {
    label: '一致性哈希环（虚拟节点）',
    blurb: '经典 Karger 方案，节点加在环上，键顺时针找第一个节点',
    supports: { addTail: true, removeAny: true, insertAny: true },
  },
  rendezvous: {
    label: 'Rendezvous / HRW',
    blurb: '每个键对每个节点打分取最大，无环结构，天然均匀',
    supports: { addTail: true, removeAny: true, insertAny: true },
  },
  jump: {
    label: 'Jump Consistent Hash',
    blurb: 'Google 2014，O(log n) 无状态；只支持在末尾追加桶，桶序不能重排',
    supports: { addTail: true, removeAny: false, insertAny: false },
  },
  maglev: {
    label: 'Maglev 查找表',
    blurb: 'Google 2016，预计算查找表换取 O(1) 定位',
    supports: { addTail: true, removeAny: true, insertAny: true },
  },
};

function assertNodes(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) {
    throw new Error('nodes 必须是非空数组');
  }
  const seen = new Set();
  for (const n of nodes) {
    if (typeof n !== 'string' || n.length === 0) throw new Error('节点名必须是非空字符串');
    if (seen.has(n)) throw new Error(`节点名重复：${n}`);
    seen.add(n);
  }
}

function isPrime(n) {
  if (!Number.isInteger(n) || n < 2) return false;
  if (n % 2 === 0) return n === 2;
  for (let i = 3; i * i <= n; i += 2) if (n % i === 0) return false;
  return true;
}

/** 环：按坐标升序；同坐标按节点下标定序，保证跨进程稳定 */
function buildRing(nodes, vnodes, seed) {
  const points = [];
  for (let ni = 0; ni < nodes.length; ni++) {
    for (let v = 0; v < vnodes; v++) {
      points.push({ pos: hash64(`${nodes[ni]}#${v}`, seed), idx: ni });
    }
  }
  points.sort((a, b) => (a.pos < b.pos ? -1 : a.pos > b.pos ? 1 : a.idx - b.idx));
  return points;
}

/** Maglev 填充：轮转轮次，每节点沿自己的置换序列找第一个空槽 */
function buildMaglevTable(nodes, tableSize, seed) {
  const M = tableSize;
  const table = new Int32Array(M).fill(-1);
  const offsets = nodes.map((n) => hash32(n, seed) % M);
  const skips = nodes.map((n) => (hash32(n, (seed ^ 0x5bf03635) >>> 0) % (M - 1)) + 1);
  let filled = 0;
  let round = 0;
  // M 是质数时 skip ∈ [1, M-1] 必然与 M 互质 → 置换能遍历全表
  while (filled < M && round <= M) {
    for (let i = 0; i < nodes.length && filled < M; i++) {
      const pos = (offsets[i] + round * skips[i]) % M;
      if (table[pos] === -1) {
        table[pos] = i;
        filled++;
      }
    }
    round++;
  }
  if (filled < M) throw new Error('Maglev 表未填满，tableSize 必须是质数');
  return table;
}

/** Jump Consistent Hash：桶数变化时的稳定映射，桶序敏感 */
function jumpBucket(key, numBuckets) {
  const nb = BigInt(numBuckets);
  let b = -1n;
  let j = 0n;
  let k = key & U64_MASK;
  while (j < nb) {
    b = j;
    k = (k * 2862933555777941757n + 1n) & U64_MASK;
    const denom = (k >> 33n) + 1n;
    j = ((b + 1n) * (1n << 31n)) / denom;
  }
  return Number(b);
}

/**
 * 创建方案实例。
 * @param {{type:string, nodes:string[], vnodes?:number, tableSize?:number, seed?:number}} spec
 */
export function createScheme(spec) {
  const { type, nodes } = spec;
  const vnodes = spec.vnodes ?? 160;
  const tableSize = spec.tableSize ?? 65537;
  const seed = spec.seed ?? 0;
  const list = [...nodes];

  if (!SCHEME_INFO[type]) throw new Error(`未知方案：${type}`);
  assertNodes(list);
  if (!Number.isInteger(vnodes) || vnodes < 1) throw new Error('vnodes 必须是正整数');
  if (!isPrime(tableSize)) throw new Error(`tableSize 必须是质数，收到 ${tableSize}`);

  const base = {
    type,
    nodes: list,
    seed,
    params: { vnodes, tableSize },
    info: SCHEME_INFO[type],
  };

  if (type === 'modulo') {
    const n = list.length;
    return {
      ...base,
      locateIdx(key) {
        return hash32(key, seed) % n;
      },
      internals: {},
    };
  }

  if (type === 'ring') {
    const points = buildRing(list, vnodes, seed);
    const positions = points.map((p) => p.pos);
    const owner = points.map((p) => p.idx);
    const n = points.length;
    return {
      ...base,
      locateIdx(key) {
        const h = hash64(key, seed);
        let lo = 0;
        let hi = n - 1;
        if (h > positions[hi]) return owner[0];
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (positions[mid] < h) lo = mid + 1;
          else hi = mid;
        }
        return owner[lo];
      },
      internals: { positions, owner },
    };
  }

  if (type === 'rendezvous') {
    const n = list.length;
    return {
      ...base,
      locateIdx(key) {
        let best = -1;
        let bestScore = -1n;
        for (let i = 0; i < n; i++) {
          const s = hash64(`${list[i]}\u0000${key}`, seed);
          if (s > bestScore) {
            bestScore = s;
            best = i;
          }
        }
        return best;
      },
      internals: {},
    };
  }

  if (type === 'jump') {
    const n = list.length;
    return {
      ...base,
      locateIdx(key) {
        return jumpBucket(hash64(key, seed), n);
      },
      internals: {},
    };
  }

  // maglev
  const table = buildMaglevTable(list, tableSize, seed);
  return {
    ...base,
    locateIdx(key) {
      return table[hash32(key, seed) % tableSize];
    },
    internals: { table },
  };
}

/** 批量定位：返回 Int32Array，避免 5 万次对象分配 */
export function locateMany(scheme, keys) {
  const out = new Int32Array(keys.length);
  for (let i = 0; i < keys.length; i++) out[i] = scheme.locateIdx(keys[i]);
  return out;
}

/**
 * 方案在「加入一个节点」时，理论上应该搬迁多少比例的键。
 * 这是解析侧（闭式/几何），与模拟侧完全独立 —— 双实现互证的基准。
 */
export function expectedMigration(scheme, nextScheme, newNodeIdx) {
  const n = scheme.nodes.length;
  const m = nextScheme.nodes.length;
  if (m <= n) throw new Error('expectedMigration 只用于扩容场景');
  const newIdx = newNodeIdx ?? m - 1;

  if (scheme.type === 'modulo') {
    // P(键不动) = gcd(n, m) / m  —— 同余 x≡x (mod n, mod m) 在 [0, lcm) 内恰有 gcd(n,m)*... 见 ARCHITECTURE §3
    const g = gcd(n, m);
    return { ratio: 1 - g / m, kind: 'number-theory', detail: `1 - gcd(${n},${m})/${m}` };
  }

  if (scheme.type === 'ring') {
    // 精确值来自新环的几何：新节点占的弧长 / 2^64（均匀键下即期望搬迁比例）
    //
    // 归属方向必须与 locate 一致：locate 返回「顺时针第一个 pos >= h 的点」，
    // 所以点 i 拥有的是 (pos[i-1], pos[i]]，而不是 [pos[i], pos[i+1])。
    // 另外绕回段 (pos[last], 2^64) 归点 0（locate 在 h > pos[last] 时返回 owner[0]），
    // 与 [0, pos[0]] 一起算进点 0 的弧长。
    // 算错方向时总和仍是 2^64，所以「加起来等于 1」并不能证明弧长分配是对的。
    const { positions, owner } = nextScheme.internals;
    const total = positions.length;
    let arc = 0n;
    for (let i = 0; i < total; i++) {
      if (owner[i] !== newIdx) continue;
      const start = i === 0 ? 0n : positions[i - 1];
      const end = positions[i];
      arc += end - start;
      if (i === 0) arc += RING_SPACE - positions[total - 1];
    }
    // 先放大再除，避免 Number(2^64) 的整数精度损失直接落到比值上
    const scaled = Number((arc * 1_000_000_000n) / RING_SPACE) / 1e9;
    return {
      ratio: scaled,
      kind: 'geometry',
      detail: `新节点在新环上占据 ${(scaled * 100).toFixed(3)}% 的弧长`,
    };
  }

  if (scheme.type === 'maglev') {
    const { table } = nextScheme.internals;
    let c = 0;
    for (let i = 0; i < table.length; i++) if (table[i] === newIdx) c++;
    return { ratio: c / table.length, kind: 'lookup-table', detail: `新节点占 ${c}/${table.length} 个槽` };
  }

  // rendezvous / jump：每个键独立地以 1/(n+1) 概率落到新节点
  return { ratio: 1 / m, kind: 'closed-form', detail: `1/${m}` };
}

function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}
