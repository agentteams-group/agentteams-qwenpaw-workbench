/**
 * PPT/PPTX 预览的纯逻辑（不依赖 React / DOM，可在 node 里直接测）。
 *
 * 对应 Dashboard 可移植的几项做法（Dashboard 用 @extend-ai/react-pptx 的
 * wasm viewer；工作台是单文件 Blob 插件，只能用现有 @web-ppt/core）：
 *
 * 1) 每页只 render + sanitize 一次：{@link createPptxSlideCache} 是有界 LRU，
 *    主画面与缩略图共用同一个实例；@web-ppt/core 的 .pptx 本身对每页惰性
 *    解析（首次访问 slides[i] 才解析），所以缓存的是 sanitize 后的 SVG 串。
 * 2) 键盘/滚轮翻页判定：{@link planPptxKeyTurn} / {@link planPptxWheelTurn}。
 *    输入区/可编辑区、修饰键、组合输入不拦截；滚轮忽略 Ctrl/横向滚动，
 *    400ms 节流 + 小 delta 过滤（触控板惯性尾段不连续翻页）；首/末页不
 *    接管滚动（让弹窗本身还能滚）。
 *
 * 组件侧（DocumentPreview.tsx）只负责 DOM 接线：IntersectionObserver 懒缩略图、
 * 事件监听、加载/错误/取消与 Presentation.dispose。
 */

/** 每份演示文稿保留的 sanitize SVG 缓存条目上限（LRU）。 */
export const PPTX_SVG_CACHE_LIMIT = 32;

/** 两次滚轮翻页之间的最小间隔（防触控板惯性过度翻页）。 */
export const PPTX_WHEEL_TURN_THROTTLE_MS = 400;

/** 像素模式下小于该值的 deltaY 视为惯性尾段（不翻页，但吞掉事件避免页面抖）。 */
export const PPTX_WHEEL_TURN_MIN_DELTA = 4;

export interface PptxSlideCacheStats {
  /** 实际调用 render 的次数（含失败尝试）。 */
  renders: number;
  /** 实际调用 sanitize 的次数（含失败尝试）。 */
  sanitizes: number;
  /** get() 命中缓存次数。 */
  hits: number;
  /** get() 未命中次数。 */
  misses: number;
  /** 因超出上限被淘汰的条目数。 */
  evictions: number;
  /** 当前缓存条目数。 */
  size: number;
  /** 缓存上限。 */
  limit: number;
}

export interface PptxSlideCacheOptions {
  /** 有界 LRU 上限，默认 {@link PPTX_SVG_CACHE_LIMIT}。 */
  maxEntries?: number;
  /** 把第 index 页渲染成未 sanitize 的 SVG（通常包 renderSlideToSvg）。 */
  render: (index: number) => string;
  /** 可信边界：SVG 注入前清理脚本/事件处理器/外链（组件里是 sanitizeSvg）。 */
  sanitize: (markup: string) => string;
}

export interface PptxSlideCache {
  /** 命中直接返回；未命中则 render → sanitize → 入缓存（失败不缓存、向上抛）。 */
  get(index: number): string;
  /** 只读探测（不改变 LRU 顺序、不计统计），用于渲染期无闪烁取当前页。 */
  peek(index: number): string | undefined;
  /** 释放全部条目并清零统计（组件卸载/数据变化时调用）。 */
  clear(): void;
  /** 当前条目数。 */
  size(): number;
  /** 统计快照（benchmark / 测试用）。 */
  stats(): PptxSlideCacheStats;
}

function assertPageIndex(index: number): void {
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError(`无效的页码：${index}`);
  }
}

/**
 * 创建每页 SVG 的有界 LRU 缓存。
 *
 * 语义：同一页第一次 get() 触发 render + sanitize（各 1 次），之后命中；
 * 命中会把该页移到最新位；超过 maxEntries 淘汰最久未用的一页。render 或
 * sanitize 抛错时不写缓存（下次仍会重试），错误原样向上抛给调用方。
 */
export function createPptxSlideCache(
  options: PptxSlideCacheOptions,
): PptxSlideCache {
  const limit = Math.max(1, Math.floor(options.maxEntries ?? PPTX_SVG_CACHE_LIMIT));
  const entries = new Map<number, string>();
  const counters = {
    renders: 0,
    sanitizes: 0,
    hits: 0,
    misses: 0,
    evictions: 0,
  };

  return {
    get(index: number): string {
      assertPageIndex(index);
      const cached = entries.get(index);
      if (cached !== undefined) {
        counters.hits += 1;
        // 刷新 LRU 位置：先删再插，Map 的插入序即最近使用序。
        entries.delete(index);
        entries.set(index, cached);
        return cached;
      }
      counters.misses += 1;
      counters.renders += 1;
      const raw = options.render(index);
      counters.sanitizes += 1;
      const markup = options.sanitize(raw);
      if (entries.size >= limit) {
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) {
          entries.delete(oldest);
          counters.evictions += 1;
        }
      }
      entries.set(index, markup);
      return markup;
    },
    peek(index: number): string | undefined {
      assertPageIndex(index);
      return entries.get(index);
    },
    clear(): void {
      entries.clear();
      counters.renders = 0;
      counters.sanitizes = 0;
      counters.hits = 0;
      counters.misses = 0;
      counters.evictions = 0;
    },
    size(): number {
      return entries.size;
    },
    stats(): PptxSlideCacheStats {
      return { ...counters, size: entries.size, limit };
    },
  };
}

export interface PptxKeyInput {
  /** KeyboardEvent.key */
  key: string;
  /** 当前页（0-based）。 */
  page: number;
  /** 总页数。 */
  total: number;
  defaultPrevented?: boolean;
  isComposing?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  /** 长按自动重复：不连续翻页（避免一按到底），但仍吞掉默认滚动。 */
  repeat?: boolean;
  /** 事件目标在输入框/可编辑区/滑块里（由组件按 DOM 判定后传入）。 */
  editable?: boolean;
}

export interface PptxKeyPlan {
  /** 是否由预览接管该按键（接管时组件 preventDefault + stopPropagation）。 */
  handled: boolean;
  /** 目标页；null 表示接管但不翻页（长按重复/已在首末页）。 */
  page: number | null;
}

/**
 * 键盘翻页判定（对齐 Dashboard 的 ArrowLeft/Right/Up/Down，并补 Home/End/
 * PageUp/PageDown）：左/上/PageUp 上一页，右/下/PageDown 下一页，Home 首页，
 * End 末页。输入区/可编辑区、Alt/Ctrl/Meta/Shift 组合键、输入法组合中、
 * 已被内层组件处理过（defaultPrevented）的按键一律不拦截。
 */
export function planPptxKeyTurn(input: PptxKeyInput): PptxKeyPlan {
  const noop: PptxKeyPlan = { handled: false, page: null };
  if (input.defaultPrevented || input.isComposing || input.editable) return noop;
  if (input.altKey || input.ctrlKey || input.metaKey || input.shiftKey) {
    return noop;
  }
  if (input.total <= 1) return noop;

  let target: number;
  switch (input.key) {
    case "ArrowLeft":
    case "ArrowUp":
    case "PageUp":
      target = input.page - 1;
      break;
    case "ArrowRight":
    case "ArrowDown":
    case "PageDown":
      target = input.page + 1;
      break;
    case "Home":
      target = 0;
      break;
    case "End":
      target = input.total - 1;
      break;
    default:
      return noop;
  }
  target = Math.min(input.total - 1, Math.max(0, target));
  if (input.repeat) return { handled: true, page: null };
  return { handled: true, page: target === input.page ? null : target };
}

export interface PptxWheelInput {
  deltaX: number;
  deltaY: number;
  /** WheelEvent.deltaMode：0=像素，1=行，2=页。 */
  deltaMode?: number;
  ctrlKey?: boolean;
  /** 事件时间（performance.now()）。 */
  now: number;
  /** 上一次成功翻页的时间；未翻过页传 -Infinity。 */
  lastTurnAt: number;
  page: number;
  total: number;
}

export interface PptxWheelPlan {
  /** 是否 preventDefault（接管该滚轮事件，不让弹窗跟着滚）。 */
  preventDefault: boolean;
  /** 目标页；null 表示不翻页。 */
  page: number | null;
  /** 调用方应保存的 lastTurnAt（只有真正翻页才推进）。 */
  lastTurnAt: number;
}

/**
 * 滚轮翻页判定（对齐 Dashboard）：
 * - Ctrl（含触控板捏合/浏览器缩放）不拦截；
 * - 横向滚动（|deltaY| <= |deltaX|）不拦截，交给缩略图条等横向容器；
 * - 单页演示不接管；
 * - 像素模式下 |deltaY| < 4 视为惯性尾段：吞事件但不翻页；
 * - 距上次翻页 400ms 内的连续事件：吞事件但不翻页（防惯性过度翻页）；
 * - 已在首页/末页：不接管，让弹窗还能正常滚动。
 */
export function planPptxWheelTurn(input: PptxWheelInput): PptxWheelPlan {
  const idle: PptxWheelPlan = {
    preventDefault: false,
    page: null,
    lastTurnAt: input.lastTurnAt,
  };
  if (input.ctrlKey) return idle;
  if (Math.abs(input.deltaY) <= Math.abs(input.deltaX)) return idle;
  if (input.total <= 1) return idle;

  const deltaMode = input.deltaMode ?? 0;
  if (deltaMode === 0 && Math.abs(input.deltaY) < PPTX_WHEEL_TURN_MIN_DELTA) {
    return { preventDefault: true, page: null, lastTurnAt: input.lastTurnAt };
  }
  if (input.now - input.lastTurnAt < PPTX_WHEEL_TURN_THROTTLE_MS) {
    return { preventDefault: true, page: null, lastTurnAt: input.lastTurnAt };
  }

  const step = input.deltaY > 0 ? 1 : -1;
  const target = Math.min(input.total - 1, Math.max(0, input.page + step));
  if (target === input.page) return idle;
  return { preventDefault: true, page: target, lastTurnAt: input.now };
}
