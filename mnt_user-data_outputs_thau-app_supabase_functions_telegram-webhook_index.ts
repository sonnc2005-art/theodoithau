// Nhận tin gửi tới bot Telegram, ghép chat_id với tài khoản qua mã liên kết 8 ký tự (deep link ?start=MÃ).
import { createClient } from "npm:@supabase/supabase-js@2";
const env = (k: string) => Deno.env.get(k) ?? "";
const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const say = (chat: string | number, text: string) =>
  fetch(`https://api.telegram.org/bot${env("TELEGRAM_BOT_TOKEN")}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text }),
  }).catch(() => {});

Deno.serve(async (req) => {
  const secret = env("TELEGRAM_WEBHOOK_SECRET");
  if (!secret || req.headers.get("x-telegram-bot-api-secret-token") !== secret) return new Response("forbidden", { status: 403 });
  const m = (await req.json().catch(() => null))?.message;
  const chat = m?.chat?.id;
  if (!chat || m?.chat?.type !== "private") return new Response("ok");
  const code = String(m?.text ?? "").toUpperCase().match(/\b[0-9A-F]{8}\b/)?.[0];
  if (!code) {
    await say(chat, "Xin chào! Hãy mở ứng dụng Theo dõi thầu, vào mục Nhận nhắc việc, bấm Liên kết Telegram rồi bấm Start tại đây.");
    return new Response("ok");
  }
  const { data } = await sb.from("telegram_links").select("user_id,code_at").eq("code", code).maybeSingle();
  if (!data || Date.now() - Date.parse(data.code_at) > 15 * 60e3) {
    await say(chat, "Mã không đúng hoặc đã hết hạn (15 phút). Hãy tạo mã mới trong ứng dụng.");
    return new Response("ok");
  }
  const { error } = await sb.from("telegram_links").update({ chat_id: String(chat), code: null, code_at: null }).eq("user_id", data.user_id);
  await say(chat, error ? "Không liên kết được (tài khoản Telegram này có thể đã liên kết với người khác)." : "Đã liên kết. Bạn sẽ nhận nhắc việc thầu tại đây.");
  return new Response("ok");
});
