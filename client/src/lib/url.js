/* Normalise whatever the user typed in the Connect dialog into a WebSocket
   base URL (no path suffix — the relay caller appends /ws; the foxglove
   bridge lives at the root).

   ws(s)://host[:port]   → as-is
   http(s)://host[:port] → ws(s)://host[:port]
   host[:port]           → ws(s):// by the page's own protocol: an https
                           page can't open ws:// (mixed content), so a
                           scheme-less address on an https page becomes wss. */

const pageIsSecure = () =>
  typeof location !== "undefined" && location.protocol === "https:";

export const toWsBase = base => {
  let b = (base || "").trim().replace(/\/+$/, "");
  if (!b) return "";
  if (b.startsWith("ws://") || b.startsWith("wss://")) return b;
  if (b.startsWith("http://") || b.startsWith("https://")) return b.replace(/^http/i, "ws");
  return (pageIsSecure() ? "wss://" : "ws://") + b;
};
