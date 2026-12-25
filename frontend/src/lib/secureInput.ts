// 浏览器端 secure-input 信封：AES-256-GCM 加密凭据，RSA-OAEP 包裹 CEK。
// 明文/密钥只存在当前 WebView 内存；不写入聊天、日志或磁盘。
//
// 另含两个纯函数（无 DOM / 宿主依赖，可直接单测）：
//   - validBinding：Dashboard #420 `validBinding` 语义，校验新 provider
//     （agent-env / mcp-header / model-key）的目标绑定，非法绑定不显示可填表单；
//   - secureReceipts：Dashboard #420 `secureReceipts` 语义，从 Manager 的
//     secure-input 卡片消息与用户回执归并 linked receipts（供隐藏回执消息 +
//     在卡片上显示回执摘要）。

import type { RoomMessage } from "../api/domains/chat";

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** 与 Controller secure-input（RSA-OAEP-SHA256 + AES-GCM, AAD=id）对应。 */
export async function sealSecureInput(
  id: string,
  publicKey: string,
  secret: string,
): Promise<{ wrappedKey: string; iv: string; ciphertext: string }> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("crypto.subtle unavailable");
  const rsa = await subtle.importKey(
    "spki",
    Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0)),
    { name: "RSA-OAEP", hash: "SHA-256" },
    false,
    ["wrapKey"],
  );
  const aes = await subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    true,
    ["encrypt"],
  );
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const encoder = new TextEncoder();
  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(id) },
    aes,
    encoder.encode(secret),
  );
  const wrappedKey = await subtle.wrapKey("raw", aes, rsa, "RSA-OAEP");
  return {
    wrappedKey: base64(new Uint8Array(wrappedKey)),
    iv: base64(iv),
    ciphertext: base64(new Uint8Array(ciphertext)),
  };
}

// ── 目标绑定校验（Dashboard #420 / AT 1.3.1 secure_input*）────────────
// 服务端为 agent-env / mcp-header / model-key 生成唯一的 target 与 endpoint：
//   agent-env   target = name · field, endpoint = agent-env://name/field
//   model-key   target = name · field(field 必须 apiKey), endpoint = model://name/<type>
//               或用户配置的 http(s) 模型地址（无凭据/query/fragment）
//   mcp-header  target = name · field, endpoint = 已注册 HTTP MCP 的后端地址
// 页面只信任 Controller 返回的绑定；绑定不自洽 = 不显示表单（按无权填写处理）。
// 旧 provider（github/openai/bailian/mcp/无/未知）保持原行为（恒 true）。

export interface SecureInputBinding {
  provider?: string | null;
  field?: string | null;
  name?: string;
  endpoint?: string;
  target?: string;
}

const TARGETED_PROVIDERS = new Set(["agent-env", "mcp-header", "model-key"]);
/** AT inputName：name 必须是字母数字开头、≤128 位。 */
const BINDING_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
/** AT secureenv.Allowed：变量名仅字母/数字/下划线且非数字开头。 */
const ENV_FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
/** AT mcpParameterName + 长度上限。 */
const HEADER_FIELD_RE = /^[A-Za-z0-9_.-]{1,128}$/;
/** model://<name>/<type> 的 type（AT inputName 的宽松版，同 Dashboard）。 */
const MODEL_TYPE_RE = /^[A-Za-z0-9_.-]{1,128}$/;

export function validBinding(card: SecureInputBinding): boolean {
  const provider = card.provider ?? "";
  if (!TARGETED_PROVIDERS.has(provider)) return true;
  const { field, name = "", endpoint = "", target } = card;
  if (!field || !BINDING_NAME_RE.test(name) || target !== `${name} · ${field}`) {
    return false;
  }
  if (provider === "agent-env") {
    return (
      ENV_FIELD_RE.test(field) && endpoint === `agent-env://${name}/${field}`
    );
  }
  if (provider === "model-key") {
    if (field !== "apiKey") return false;
    const prefix = `model://${name}/`;
    if (endpoint.startsWith(prefix)) {
      return MODEL_TYPE_RE.test(endpoint.slice(prefix.length));
    }
  } else if (!HEADER_FIELD_RE.test(field)) {
    return false;
  }
  try {
    const url = new URL(endpoint);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      !!url.hostname &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  } catch {
    return false;
  }
}

// ── Linked receipts（Dashboard #420 / AT 1.3.1 安全输入回执）──────────
// 用户完成/取消卡片后在私聊里回执（不带凭据）：
//   `安全输入 · <target> · 已保存，请验证连接。|已取消。|…凭证未保存。`
// 关联证据（任一即可）：m.reference 指向卡片事件、content
// `org.agentteams.secure_input_receipt`、或 unsigned.transaction_id
// `secure-input-<32hex>-receipt`。回执只对本人生效，并且必须 @ 卡片发送者
// （Manager）；命中后从聊天列表隐藏，在卡片上显示摘要。

export type SecureInputReceiptKind = "submitted" | "cancelled" | "unsaved";

export interface SecureInputReceipt {
  /** 卡片显示的目标（name 或 name · field）。 */
  target: string;
  /** 结果分类：你已提交 / 你已取消 / 未保存。 */
  kind: SecureInputReceiptKind;
  /** 回执事件时间（origin_server_ts）。 */
  time: number;
}

export interface SecureInputReceiptsResult {
  /** 卡片 id → 回执摘要。 */
  receipts: Map<string, SecureInputReceipt>;
  /** 应隐藏的回执事件 id。 */
  hidden: Set<string>;
}

/** 回执正文（先剥 `@localpart ` 前缀）。与卡片 receipts 正文逐字对应。 */
const RECEIPT_BODY_RE =
  /^安全输入 · ([A-Za-z0-9_.-]{1,128}(?: · [A-Za-z0-9_.-]{1,128})?) · (已保存，请验证连接。|已取消。|(?:目标已变化，请重新发起。|连接已变化，请重新发起。|同名连接已存在。)凭证未保存。)$/;
const RECEIPT_TXN_RE = /^secure-input-([a-f0-9]{32})-receipt$/;

// 卡片 marker 解析与 lib/runtimeHitl.secureInputMessage 同口径（精确单行
// marker；代码块/引用中的 marker 忽略）。这里内联一份，保持本文件零相对
// value import —— tests/runtime-hitl.test.mts 用 node --experimental-strip-types
// 直 import 本文件，相对 import 缺 .ts 后缀会解析失败。
const CARD_MARKER_RE = /^\[secure_input:([a-f0-9]{32})\]$/;

function cardMarkerId(text: string): string | undefined {
  return CARD_MARKER_RE.exec(text.trim())?.[1];
}

/** 单行 marker → 卡片 id；版式不合规（非单行/引用/代码块内）→ undefined。 */
function secureInputCardId(text: string): string | undefined {
  const lines = text.trim().split(/\r?\n/);
  const indices = lines.flatMap((line, index) =>
    line === line.trim() && cardMarkerId(line) ? [index] : [],
  );
  if (indices.length !== 1) return undefined;
  const index = indices[0];
  const before = lines.slice(0, index).join("\n").trim();
  if (
    index > 0 &&
    (lines[index - 1].trim() ||
      lines[index + 1]?.trim() ||
      before.startsWith(">") ||
      /^\s*(?:```|~~~)/m.test(before))
  ) {
    return undefined;
  }
  return cardMarkerId(lines[index]);
}

function receiptKind(result: string): SecureInputReceiptKind {
  if (result.startsWith("已保存")) return "submitted";
  if (result === "已取消。") return "cancelled";
  return "unsaved";
}

/**
 * 归并当前消息列表里的 secure-input 回执。
 * @param messages 房间消息（RoomMessage[]，按时间升序）。
 * @param manager 卡片发送者（Manager MXID）；可为单值或候选列表；缺省/空
 *   时退化为「任意发送者发出的卡片」，仅用于拿不到 Manager 名表的降级路径。
 * @param user 当前登录用户 MXID（回执发送者）。
 */
export function secureReceipts(
  messages: readonly RoomMessage[],
  manager?: string | readonly string[] | null,
  user?: string | null,
): SecureInputReceiptsResult {
  const receipts = new Map<string, SecureInputReceipt>();
  const hidden = new Set<string>();
  if (!user) return { receipts, hidden };
  const managers: string[] =
    typeof manager === "string" ? [manager] : manager ? [...manager] : [];

  // ① Manager 的卡片消息：event_id → 卡片 id + 发送者（用于 m.reference 关联）。
  const cards = new Map<string, { id: string; sender: string }>();
  const cardSenders = new Map<string, Set<string>>();
  for (const msg of messages) {
    if (!msg || msg.msgtype !== "m.text" || msg.pending || msg.redacted) continue;
    if (typeof msg.body !== "string" || !msg.event_id) continue;
    if (msg.sender === user) continue;
    if (managers.length > 0 && !managers.includes(msg.sender)) continue;
    const card = secureInputCardId(msg.body);
    if (!card) continue;
    cards.set(msg.event_id, { id: card, sender: msg.sender });
    const senders = cardSenders.get(card) ?? new Set<string>();
    senders.add(msg.sender);
    cardSenders.set(card, senders);
  }
  if (cards.size === 0) return { receipts, hidden };
  const ids = new Set(cardSenders.keys());

  // ② 当前用户的回执：必须恰好 @ 卡片发送者，且关联到已知卡片 id。
  for (const msg of messages) {
    if (!msg || msg.sender !== user || msg.msgtype !== "m.text") continue;
    if (msg.pending || msg.redacted || typeof msg.body !== "string" || !msg.event_id) {
      continue;
    }
    const mentions = msg.mentions;
    if (!mentions || mentions.length !== 1) continue;
    const linked = msg.reference ? cards.get(msg.reference) : undefined;
    const explicit = msg.secureInputReceipt;
    const txn = RECEIPT_TXN_RE.exec(String(msg.transactionId ?? ""))?.[1];
    const id =
      linked?.id ?? (typeof explicit === "string" ? explicit : undefined) ?? txn;
    if (typeof id !== "string" || !ids.has(id)) continue;
    const senders = cardSenders.get(id);
    if (!senders) continue;
    const senderOk = linked
      ? mentions[0] === linked.sender
      : senders.has(mentions[0]);
    if (!senderOk) continue;
    const body = msg.body.replace(/^@[^\s]+\s+/, "");
    const match = RECEIPT_BODY_RE.exec(body);
    if (!match) continue;
    receipts.set(id, {
      target: match[1],
      kind: receiptKind(match[2]),
      time: Number(msg.origin_server_ts) || 0,
    });
    hidden.add(msg.event_id);
  }
  return { receipts, hidden };
}
