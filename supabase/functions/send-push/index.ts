// 우리끼리(옛 이름 데일리미션) 푸시 알림 보내기 (Supabase Edge Function)
//
// GET  → 브라우저가 푸시 구독할 때 쓰는 공개 키를 돌려준다
// POST → 아직 안 보낸 알림(notifications)을 가져가서 각 기기로 푸시를 보낸다
//        DB 트리거(kick_push)가 알림이 생길 때마다 부른다. 누가 불러도 "밀린 알림 보내기"만 하므로 안전하다.
//
// 푸시 서명 키(VAPID)는 처음 실행될 때 스스로 만들어 DB의 private 스키마에 저장한다.
// 그래서 대시보드에 비밀 키를 따로 넣을 필요가 없다.
import * as webpush from "jsr:@negrel/webpush@0.5.0";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

let appServer: webpush.ApplicationServer | null = null;
let publicKey = "";

async function setup() {
  if (appServer) return;
  const got = await db.rpc("push_get_vapid");
  if (got.error) throw got.error;
  let exported = got.data;
  if (!exported) {
    const keys = await webpush.generateVapidKeys({ extractable: true });
    const saved = await db.rpc("push_save_vapid", {
      p_vapid: await webpush.exportVapidKeys(keys),
      p_public: await webpush.exportApplicationServerKey(keys),
    });
    if (saved.error) throw saved.error;
    exported = saved.data;
  }
  const vapidKeys = await webpush.importVapidKeys(exported, { extractable: false });
  publicKey = await webpush.exportApplicationServerKey(vapidKeys);
  appServer = await webpush.ApplicationServer.new({
    contactInformation: "https://dameeng.github.io/daily_mission/",
    vapidKeys,
  });
}

type Row = { id: string; kind: string; body: string; group_id: string; endpoint: string; p256dh: string; auth: string };

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    await setup();
    if (req.method === "GET") return json({ publicKey });

    const claimed = await db.rpc("push_claim");
    if (claimed.error) throw claimed.error;
    const rows = (claimed.data ?? []) as Row[];
    let sent = 0, dropped = 0, failed = 0;
    await Promise.all(rows.map(async (r) => {
      try {
        await appServer!
          .subscribe({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } })
          .pushTextMessage(
            JSON.stringify({ title: "우리끼리", body: r.body, tag: r.id, kind: r.kind, group: r.group_id }),
            { ttl: 6 * 3600, urgency: webpush.Urgency.High },
          );
        sent++;
      } catch (e) {
        if (e instanceof webpush.PushMessageError && (e.isGone() || e.response.status === 404)) {
          await db.rpc("push_drop", { p_endpoint: r.endpoint }); // 앱을 지웠거나 알림을 끈 기기
          dropped++;
        } else {
          failed++;
          console.error(String(e));
        }
      }
    }));
    return json({ sent, dropped, failed });
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error)?.message ?? e) }, 500);
  }
});
