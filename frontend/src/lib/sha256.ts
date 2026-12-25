/**
 * SHA-256 校验（#428/#429）：复制/移动/上传写后读回比对用的单一实现。
 *
 * 浏览器需 secure context（HTTPS / localhost）才暴露 `crypto.subtle`；
 * 不可用时 fail-closed 抛错——调用方据此保留原件、不执行删除。
 */
export async function sha256Hex(data: Blob): Promise<string> {
  const subtle = typeof globalThis !== "undefined" ? globalThis.crypto?.subtle : undefined;
  if (!subtle) {
    throw new Error("当前环境不支持 SHA-256 校验（请使用 HTTPS 连接）");
  }
  const bytes = new Uint8Array(await subtle.digest("SHA-256", await data.arrayBuffer()));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
