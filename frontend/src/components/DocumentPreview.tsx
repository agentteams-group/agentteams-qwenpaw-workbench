import type { DocumentKind } from "../documentPreview";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { parse as parsePowerPoint, renderSlideToSvg } from "@web-ppt/core";
import type { Presentation } from "@web-ppt/core";
import {
  createPptxSlideCache,
  planPptxKeyTurn,
  planPptxWheelTurn,
  PPTX_SVG_CACHE_LIMIT,
  type PptxSlideCache,
} from "../lib/pptxPreview";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function nowMs(): number {
  return typeof performance !== "undefined" &&
    typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

/**
 * 键盘翻页不拦截输入区/可编辑区（对齐 Dashboard 的 target 判定，补 textbox /
 * combobox 与 contenteditable="false" 例外）。图片预览、弹窗里的输入框等
 * 仍保持原生按键行为。
 */
function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  return !!target.closest(
    'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="slider"]',
  );
}

interface DocumentPreviewProps {
  kind: DocumentKind;
  data: ArrayBuffer;
  onError: (message: string) => void;
}

/** PDF 用宿主同款浏览器原生 <embed>；PPT/PPTX 用纯前端 SVG 渲染。 */
export function DocumentPreview({
  kind,
  data,
  onError,
}: DocumentPreviewProps) {
  return kind === "pdf" ? (
    <PdfPreview data={data} />
  ) : (
    <PowerPointPreview data={data} onError={onError} />
  );
}

function PdfPreview({ data }: { data: ArrayBuffer }) {
  const tr = useT();
  const [url, setUrl] = React.useState("");

  React.useEffect(() => {
    const objectUrl = URL.createObjectURL(
      new Blob([data], { type: "application/pdf" }),
    );
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [data]);

  if (!url) return <DocumentLoading />;

  return (
    <div style={{ minHeight: 360 }}>
      <embed
        src={url}
        type="application/pdf"
        title={tr("PDF 预览")}
        style={{
          width: "100%",
          height: "70vh",
          minHeight: 360,
          border: 0,
          display: "block",
          borderRadius: 8,
        }}
      />
    </div>
  );
}

/** 一份演示文稿的解析结果 + 该文件专属的每页 SVG 缓存。 */
interface PowerPointSession {
  /** 数据身份：父组件换文件（新 ArrayBuffer）时旧 session 立即失效。 */
  source: ArrayBuffer;
  presentation: Presentation;
  cache: PptxSlideCache;
  slideCount: number;
  /** 幻灯片宽高比（缩略图按原比例留位，避免不同版式抖动）。 */
  aspect: number;
}

function PowerPointPreview({
  data,
  onError,
}: {
  data: ArrayBuffer;
  onError: (message: string) => void;
}) {
  const tr = useT();
  const t = useThemeColors();
  const onErrorRef = React.useRef(onError);
  onErrorRef.current = onError;
  // 同一份文件里同一个错误只回传一次（解析失败后父组件通常已切错误态，
  // 这里再防「翻页/重试/缩略图重复触发」造成的重复 onError）。
  const reportedErrors = React.useRef<Set<string>>(new Set());
  const [session, setSession] = React.useState<PowerPointSession | null>(null);
  const [page, setPage] = React.useState(0);
  const [svg, setSvg] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const stageRef = React.useRef<HTMLDivElement>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const pageRef = React.useRef(0);
  const totalRef = React.useRef(0);

  const reportError = React.useCallback((message: string) => {
    // 组件内错误态每次都展示（翻页回来再失败也要可见）；onError 同一份文件里
    // 同一个错误只回传一次。
    setError(message);
    if (reportedErrors.current.has(message)) return;
    reportedErrors.current.add(message);
    onErrorRef.current(message);
  }, []);

  // 解析一次：@web-ppt/core 解析为 Presentation（.pptx 每页仍由库惰性解析，
  // 首次访问 slides[i] 才解）。数据变化/卸载时取消异步、清缓存、dispose。
  React.useEffect(() => {
    let cancelled = false;
    let loaded: Presentation | null = null;
    let cache: PptxSlideCache | null = null;
    reportedErrors.current = new Set();
    setSession(null);
    setPage(0);
    setSvg("");
    setError(null);

    void (async () => {
      try {
        const parsed = await parsePowerPoint(data.slice(0));
        if (cancelled) {
          parsed.dispose?.();
          return;
        }
        loaded = parsed;
        const slideCount = parsed.slides.length;
        if (!slideCount) throw new Error("演示文稿没有可预览的页面");
        const ratio =
          Number.isFinite(parsed.width / parsed.height) &&
          parsed.width > 0 &&
          parsed.height > 0
            ? parsed.width / parsed.height
            : 16 / 9;
        cache = createPptxSlideCache({
          maxEntries: PPTX_SVG_CACHE_LIMIT,
          render: (index) =>
            renderSlideToSvg(parsed, parsed.slides[index], { textMode: "svg" }),
          sanitize: sanitizeSvg,
        });
        setSession({
          source: data,
          presentation: parsed,
          cache,
          slideCount,
          aspect: ratio,
        });
      } catch (err) {
        cache?.clear();
        cache = null;
        loaded?.dispose?.();
        loaded = null;
        if (!cancelled) reportError(messageOf(err));
      }
    })();

    return () => {
      cancelled = true;
      cache?.clear();
      loaded?.dispose?.();
    };
  }, [data, reportError]);

  // 只认当前 data 的 session：换文件那一帧不拿旧演示文稿的页面当新文件渲染。
  const active = session && session.source === data ? session : null;
  const total = active?.slideCount ?? 0;
  pageRef.current = page;
  totalRef.current = total;

  // 当前页的 sanitize SVG：
  // - peek 到缓存 → 当帧直接显示，不闪「加载中」；
  // - 未命中 → 先出遮罩，setTimeout(0) 让遮罩先绘制，再同步 render+sanitize。
  // 翻页/缩略图共用 active.cache，同一页只渲染一次。
  const cachedMarkup = active ? active.cache.peek(page) : undefined;
  const displaySvg = cachedMarkup ?? svg;
  // 未命中缓存（含刚翻到未渲染页）→ 遮罩；此时保留上一页的 svg 占位高度，
  // 等新页渲染完再替换，避免画布忽高忽低（遮罩底色会盖住旧画面）。
  const busy = !error && (!active || cachedMarkup === undefined);

  React.useEffect(() => {
    if (!active) return;
    if (active.cache.peek(page) !== undefined) {
      setSvg(active.cache.get(page));
      setError(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      try {
        const markup = active.cache.get(page);
        if (cancelled) return;
        setSvg(markup);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        // 失败页不保留上一页画面（否则用户会误以为还是当前页）。
        setSvg("");
        reportError(messageOf(err));
      }
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [active, page, reportError]);

  const goToPage = React.useCallback((next: number) => {
    const totalNow = totalRef.current;
    if (totalNow <= 0) return;
    const target = Math.min(totalNow - 1, Math.max(0, next));
    if (target === pageRef.current) return;
    // 同步推进 ref：同一帧内连续调用（快速按键/连点）也按最新目标累加，
    // 不等下一次 render 才更新；render 时再用 page 校准。
    pageRef.current = target;
    setError(null);
    setPage(target);
  }, []);

  // 键盘翻页：挂在弹窗 [role="dialog"] 上（只在预览挂载期间注册；不在
  // document 上抢键），Esc 完全不碰。找不到弹窗（独立使用）时退回预览根节点。
  React.useEffect(() => {
    if (!active) return;
    const scope =
      stageRef.current?.closest<HTMLElement>('[role="dialog"]') ??
      rootRef.current;
    if (!scope) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const plan = planPptxKeyTurn({
        key: event.key,
        page: pageRef.current,
        total: totalRef.current,
        defaultPrevented: event.defaultPrevented,
        isComposing: event.isComposing,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        editable: isEditableTarget(event.target),
      });
      if (!plan.handled) return;
      event.preventDefault();
      event.stopPropagation();
      if (plan.page !== null) goToPage(plan.page);
    };
    scope.addEventListener("keydown", onKeyDown);
    return () => scope.removeEventListener("keydown", onKeyDown);
  }, [active, goToPage]);

  // 滚轮翻页：只挂画布（缩略图条/弹窗其它区域仍可正常滚动）；节流 + 惯性
  // 过滤在 planPptxWheelTurn 里，Ctrl/横向滚动/首末页不接管。
  React.useEffect(() => {
    if (!active) return;
    const stage = stageRef.current;
    if (!stage) return;
    let lastTurnAt = -Infinity;
    const onWheel = (event: WheelEvent) => {
      const plan = planPptxWheelTurn({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        now: nowMs(),
        lastTurnAt,
        page: pageRef.current,
        total: totalRef.current,
      });
      lastTurnAt = plan.lastTurnAt;
      if (plan.preventDefault) event.preventDefault();
      if (plan.page !== null) goToPage(plan.page);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [active, goToPage]);

  return (
    <div ref={rootRef} data-pptx-preview="">
      <div
        ref={stageRef}
        data-pptx-stage=""
        aria-busy={busy}
        style={{
          position: "relative",
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          minHeight: 240,
          background: t.toolBg,
          borderRadius: 8,
          padding: 8,
          overflow: "auto",
        }}
      >
        {displaySvg ? (
          <div
            role="img"
            aria-label={tr("PPT 预览")}
            style={{ width: "100%" }}
            dangerouslySetInnerHTML={{ __html: displaySvg }}
          />
        ) : null}
        {error && !displaySvg ? (
          <div
            role="alert"
            style={{
              padding: "24px 12px",
              textAlign: "center",
              color: t.fail,
              fontSize: 13,
            }}
          >
            {tr("预览解析失败：{e}", { e: error })}
          </div>
        ) : null}
        {busy ? (
          <div
            style={{
              position: "absolute",
              inset: 0,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: t.bg,
              borderRadius: 8,
            }}
          >
            <DocumentLoading />
          </div>
        ) : null}
      </div>
      {active ? (
        <PageControls
          page={page + 1}
          total={active.slideCount}
          onPage={(next) => goToPage(next - 1)}
        />
      ) : null}
      {active && active.slideCount > 1 ? (
        <PowerPointThumbnails
          session={active}
          page={page}
          onSelect={goToPage}
        />
      ) : null}
    </div>
  );
}

/**
 * 缩略图导航条（横向紧凑条，不挤占主画面宽度）。
 *
 * 布局选择：Dashboard 的文档预览在右侧有独立 navigationHost 侧栏，工作台是
 * antd Modal（宽 960 / 移动端更窄），所以这里做成画布下方的横向条；当前项
 * aria-current="page" 并自动滚到可见处。每张缩略图各自用 IntersectionObserver
 * 观察，进入视口（含 160px 余量）才从同一个 SVG 缓存取图；离开视口释放 DOM
 * （缓存仍在，滚回来再次命中）。失败时保留「第 N 页」可读占位。
 */
function PowerPointThumbnails({
  session,
  page,
  onSelect,
}: {
  session: PowerPointSession;
  page: number;
  onSelect: (index: number) => void;
}) {
  const tr = useT();
  const stripRef = React.useRef<HTMLElement>(null);

  // 当前页缩略图始终滚到可见处（键盘翻页/点上一页下一页后横向滚动跟随）。
  React.useEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const current = strip.querySelector<HTMLElement>(
      `[data-pptx-page="${page}"]`,
    );
    if (current && typeof current.scrollIntoView === "function") {
      current.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [page, session]);

  return (
    <nav
      ref={stripRef}
      aria-label={tr("页面缩略图")}
      data-pptx-thumbnails=""
      style={{
        display: "flex",
        alignItems: "flex-start",
        gap: 6,
        marginTop: 8,
        padding: "2px 2px 6px",
        overflowX: "auto",
        overflowY: "hidden",
        overscrollBehaviorX: "contain",
        scrollbarWidth: "thin",
      }}
    >
      {Array.from({ length: session.slideCount }, (_, index) => (
        <SlideThumbnail
          key={index}
          index={index}
          page={page}
          session={session}
          onSelect={onSelect}
          rootRef={stripRef}
        />
      ))}
    </nav>
  );
}

function SlideThumbnail({
  index,
  page,
  session,
  onSelect,
  rootRef,
}: {
  index: number;
  page: number;
  session: PowerPointSession;
  onSelect: (index: number) => void;
  rootRef: { current: HTMLElement | null };
}) {
  const t = useThemeColors();
  const tr = useT();
  const hostRef = React.useRef<HTMLSpanElement>(null);
  const [markup, setMarkup] = React.useState("");
  const [failed, setFailed] = React.useState(false);
  const active = page === index;
  const label = tr("第 {n} 页", { n: index + 1 });

  React.useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let observer: IntersectionObserver | null = null;

    const release = () => {
      if (cancelled) return;
      setMarkup("");
      setFailed(false);
    };
    const draw = () => {
      if (cancelled) return;
      try {
        const value = session.cache.get(index);
        if (cancelled) return;
        setMarkup(value);
        setFailed(false);
      } catch {
        // 单页渲染失败不影响其它页：缩略图回退到可读页码占位。
        if (cancelled) return;
        setMarkup("");
        setFailed(true);
      }
    };

    if (typeof IntersectionObserver !== "function") {
      // 极旧环境没有 IntersectionObserver：退回立即渲染（现代浏览器都懒加载）。
      draw();
      return () => {
        cancelled = true;
      };
    }
    observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        if (entry.isIntersecting) draw();
        else release();
      },
      { root: rootRef.current ?? null, rootMargin: "0px 160px" },
    );
    observer.observe(host);

    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [index, session, rootRef]);

  return (
    <button
      type="button"
      data-pptx-page={index}
      data-pptx-thumb-state={markup ? "ready" : failed ? "failed" : "pending"}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      title={label}
      onClick={() => onSelect(index)}
      style={{
        flex: "0 0 auto",
        width: 88,
        padding: 2,
        border: 0,
        borderRadius: 6,
        background: active ? t.accentBg : "transparent",
        boxShadow: active
          ? "0 0 0 2px var(--app-accent, #FF7F16)"
          : `0 0 0 1px ${t.border}`,
        cursor: "pointer",
      }}
    >
      <span
        ref={hostRef}
        aria-hidden="true"
        style={{
          display: "block",
          width: "100%",
          aspectRatio: String(session.aspect),
          background: "#ffffff",
          borderRadius: 4,
          overflow: "hidden",
          color: t.textSecondary,
          fontSize: 10,
        }}
      >
        {markup ? (
          <span
            style={{ display: "block", width: "100%" }}
            dangerouslySetInnerHTML={{ __html: markup }}
          />
        ) : (
          <span
            style={{
              display: "flex",
              width: "100%",
              height: "100%",
              alignItems: "center",
              justifyContent: "center",
              color: failed ? t.fail : t.text,
            }}
          >
            {label}
          </span>
        )}
      </span>
    </button>
  );
}

function DocumentLoading() {
  const tr = useT();
  const t = useThemeColors();
  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        minHeight: 180,
        color: t.text,
      }}
    >
      <antd.Spin size="small" /> {tr("加载预览…")}
    </div>
  );
}

function PageControls({
  page,
  total,
  onPage,
}: {
  page: number;
  total: number;
  onPage: (next: number) => void;
}) {
  const tr = useT();
  const t = useThemeColors();
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 12,
        marginTop: 10,
        color: t.textSecondary,
        fontSize: 12,
      }}
    >
      <antd.Button
        size="small"
        disabled={page <= 1}
        onClick={() => onPage(page - 1)}
      >
        {tr("上一页")}
      </antd.Button>
      <span aria-live="polite">{`${page} / ${total}`}</span>
      <antd.Button
        size="small"
        disabled={page >= total}
        onClick={() => onPage(page + 1)}
      >
        {tr("下一页")}
      </antd.Button>
      {total > 1 ? (
        <span
          aria-hidden="true"
          style={{
            marginLeft: 4,
            fontSize: 11,
            color: t.text,
            opacity: 0.72,
          }}
        >
          ← → · Home / End
        </span>
      ) : null}
    </div>
  );
}

/**
 * PowerPoint 文件内容不可信：SVG 注入前移除脚本、事件处理器、外部/嵌套
 * 文档和可导航链接，只保留静态图形/文字。预览不执行宏，也不下载外链资源。
 */
function sanitizeSvg(markup: string): string {
  const doc = new DOMParser().parseFromString(markup, "image/svg+xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error("SVG 输出解析失败");
  }
  const blocked = new Set([
    "script",
    "foreignobject",
    "iframe",
    "object",
    "embed",
    "link",
    "meta",
    "style",
  ]);
  for (const element of Array.from(doc.querySelectorAll("*"))) {
    const tag = element.tagName.toLowerCase();
    if (blocked.has(tag)) {
      element.remove();
      continue;
    }
    for (const attr of Array.from(element.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) {
        element.removeAttribute(attr.name);
        continue;
      }
      if (
        (name === "href" || name === "xlink:href") &&
        /^\s*(javascript|data:text\/html)/i.test(attr.value)
      ) {
        element.removeAttribute(attr.name);
      }
    }
    if (tag === "a") {
      element.removeAttribute("href");
      element.removeAttribute("xlink:href");
      element.removeAttribute("target");
      element.removeAttribute("rel");
    }
  }
  const root = doc.documentElement;
  root.setAttribute("width", "100%");
  root.removeAttribute("height");
  root.setAttribute(
    "style",
    "display:block;width:100%;height:auto;max-height:65vh;margin:0 auto;",
  );
  return new XMLSerializer().serializeToString(root);
}
