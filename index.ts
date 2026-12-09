// Gửi nhắc việc qua Telegram. Được pg_cron gọi hằng ngày (xem cron.sql).
import { createClient } from "npm:@supabase/supabase-js@2";
const env = (k: string) => Deno.env.get(k) ?? "";
const sb = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const STAGES = ["Lập hồ sơ thầu", "Hồ sơ pháp lý (giấy phép lưu hành, ủy quyền hãng...)", "Hồ sơ kỹ thuật (đáp ứng kỹ thuật)", "Năng lực tài chính - Giá thành", "Soát xét hồ sơ", "Nộp hồ sơ thầu qua mạng", "Mở thầu, làm rõ, kết quả", "Làm hợp đồng", "Bàn giao, nghiệm thu", "Thanh toán"];
const THRESH = Number(env("REMIND_DAYS") || 3); // nhắc khi còn ≤ số ngày này hoặc đã quá hạn
const today = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10); // giờ Việt Nam
const left = (d: string) => Math.round((Date.parse(d) - Date.parse(today())) / 864e5);
const fmt = (d: string) => d.split("-").reverse().join("/");
async function telegram(chat: string, text: string) {
  const t = env("TELEGRAM_BOT_TOKEN");
  if (!t) return "chưa cấu hình telegram";
  const res = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4096) }) });
  const j = await res.json().catch(() => ({}));
  return j.ok ? "ok" : `lỗi ${res.status} ${j.description ?? ""}`;
}

Deno.serve(async (req) => {
  const secret = env("CRON_SECRET");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return new Response("forbidden", { status: 403 });
  const dry = new URL(req.url).searchParams.has("dry"); // ?dry=1: chỉ xem trước, không gửi
  const q = (t: string) => sb.from(t).select("*");
  const [p, b, a, r, n, z] = await Promise.all([q("profiles"), q("bids"), q("assignments"), q("reports"), q("notes"), q("telegram_links")]);
  for (const x of [p, b, a, r, n]) if (x.error) return new Response(x.error.message, { status: 500 });
  const prof = new Map<string, any>(p.data!.map((x: any) => [x.id, x] as [string, any]));
  const chat = new Map<string, string>((z.data ?? []).filter((x: any) => x.chat_id).map((x: any) => [x.user_id, x.chat_id] as [string, string]));
  const key = (x: any) => `${x.bid_id}_${x.stage}`;
  const done = new Set(r.data!.filter((x: any) => x.approved_at).map(key)); // chỉ tính khâu đã được duyệt
  const pend = new Set(r.data!.filter((x: any) => !x.approved_at).map(key)); // đã báo, chờ quản lý duyệt
  const nm = (id: string) => prof.get(id)?.full_name || prof.get(id)?.email || "?";
  const per = new Map<string, string[]>(), mgr: string[] = [];

  for (const bid of b.data!) {
    if (bid.result === "won") { // khâu 8-10: mỗi khâu có hạn riêng do quản lý đặt
      for (let i = 7; i < STAGES.length; i++) {
        const due = bid.stage_due?.[String(i)];
        if (!due || done.has(`${bid.id}_${i}`)) continue;
        const dl = left(due);
        if (dl > THRESH) continue;
        const label = dl < 0 ? `QUÁ HẠN ${-dl} ngày` : dl === 0 ? "hết hạn HÔM NAY" : `còn ${dl} ngày`;
        const icon = dl < 0 ? "⚫" : "🔴";
        const head = `${icon} ${bid.title} (${label}, hạn ${fmt(due)}): khâu ${i + 1} - ${STAGES[i]}`;
        if (pend.has(`${bid.id}_${i}`)) { mgr.push(`${head} [chờ quản lý duyệt]`); continue; }
        const us = a.data!.filter((x: any) => x.bid_id === bid.id && x.stage === i && x.kind !== "support").map((x: any) => x.user_id as string);
        for (const u of us) per.set(u, [...(per.get(u) ?? []), head]);
        mgr.push(`${head} [${us.map(nm).join(", ") || "chưa gán người"}]`);
      }
      continue;
    }
    if (bid.result || !bid.deadline) continue;
    const dl = left(bid.deadline);
    if (dl > THRESH) continue;
    const label = dl < 0 ? `QUÁ HẠN ${-dl} ngày` : dl === 0 ? "hết hạn HÔM NAY" : `còn ${dl} ngày`;
    const icon = dl < 0 ? "⚫" : "🔴";
    const parts: string[] = [];
    for (let i = 0; i < 7; i++) {
      if (bid.kind === "repair" && i === 1) continue; // thầu sửa chữa: khâu pháp lý không áp dụng
      if (done.has(`${bid.id}_${i}`)) continue;
      if (pend.has(`${bid.id}_${i}`)) { parts.push(`${i + 1}. ${STAGES[i]} [chờ quản lý duyệt]`); continue; }
      const us = a.data!.filter((x: any) => x.bid_id === bid.id && x.stage === i && x.kind !== "support").map((x: any) => x.user_id as string);
      for (const u of us) per.set(u, [...(per.get(u) ?? []), `${icon} ${bid.title} (${label}, hạn ${fmt(bid.deadline)}): khâu ${i + 1} - ${STAGES[i]}`]);
      parts.push(`${i + 1}. ${STAGES[i]} [${us.map(nm).join(", ") || "chưa gán người"}]`);
    }
    if (parts.length) mgr.push(`${icon} ${bid.title} (${label}, hạn ${fmt(bid.deadline)}), chưa xong: ${parts.join("; ")}`);
  }
  const last = new Map<string, any>();
  n.data!.forEach((x: any) => { const c = last.get(x.bid_id); if (!c || x.created_at > c.created_at) last.set(x.bid_id, x); });
  const old = [...last.values()].filter((x: any) => prof.get(x.user_id)?.role !== "manager" && Date.now() - Date.parse(x.created_at) > 864e5).length;
  if (old) mgr.push(`• ${old} cuộc hỏi đáp đang chờ quản lý trả lời hơn 1 ngày`);
  if (pend.size) mgr.push(`• ${pend.size} khâu đã báo hoàn thành, đang chờ quản lý duyệt`);

  const jobs: { to: any; title: string; lines: string[] }[] = [];
  per.forEach((lines, uid) => { const u = prof.get(uid); if (u && u.role !== "pending") jobs.push({ to: u, title: "Nhắc việc thầu: việc cần làm gấp", lines }); });
  if (mgr.length) p.data!.filter((u: any) => u.role === "manager").forEach((u: any) => jobs.push({ to: u, title: "Cảnh báo thầu cho quản lý", lines: mgr }));

  const log: any[] = [];
  for (const j of jobs) {
    const text = `${j.title}\n\n${j.lines.join("\n")}\n\n${env("APP_URL")}`;
    if (dry) { log.push({ to: j.to.email, linked: chat.has(j.to.id), text }); continue; }
    const c = chat.get(j.to.id);
    const res = c ? await telegram(c, text).catch((e) => String(e)) : "chưa liên kết telegram";
    log.push({ to: j.to.email, telegram: res });
  }
  return Response.json({ jobs: jobs.length, log });
});
