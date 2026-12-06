// 우리끼리 여행방 장소 검색 (Supabase Edge Function)
//
// POST { q: "성심당", lat?, lng? } → 카카오 장소 검색 결과 [{ kakaoId, name, cat, address, lat, lng }]
// 카카오 REST 키는 Supabase 대시보드 → Edge Functions → Secrets 의 KAKAO_REST_KEY 에만 둔다.
// 앱(GitHub Pages) 파일에는 키가 없어서 공개 저장소여도 키가 보이지 않는다.
// 로그인한 사람만 부를 수 있다 (verify_jwt).
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// 카카오 분류 → 앱의 장소 종류
function catOf(code: string, name: string): string {
  if (/술집|주점|호프|포차|바\b/.test(name)) return "bar";
  switch (code) {
    case "FD6": return "food";
    case "CE7": return "cafe";
    case "AD5": return "stay";
    case "MT1": case "CS2": return "shop";
    case "AT4": return /해수욕장|산|공원|폭포|오름|섬|계곡|숲|호수|해변/.test(name) ? "nature" : "tour";
    default: return "tour";
  }
}

type KakaoDoc = {
  id: string; place_name: string; category_name: string; category_group_code: string;
  address_name: string; road_address_name: string; x: string; y: string;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "POST 로 불러 주세요" }, 405);
  const key = Deno.env.get("KAKAO_REST_KEY");
  if (!key) return json({ error: "장소 검색 준비가 아직 안 됐어요 (카카오 키를 Supabase에 넣어 주세요)" }, 503);

  let body: { q?: string; lat?: number; lng?: number };
  try {
    body = await req.json();
  } catch {
    return json({ error: "검색어를 보내 주세요" }, 400);
  }
  const q = String(body.q ?? "").trim();
  if (!q || q.length > 50) return json({ error: "검색어는 1~50자로 넣어 주세요" }, 400);

  const url = new URL("https://dapi.kakao.com/v2/local/search/keyword.json");
  url.searchParams.set("query", q);
  url.searchParams.set("size", "15");
  // 지도 가운데를 보내 주면 가까운 곳을 먼저 (정확도 순은 그대로)
  if (typeof body.lat === "number" && typeof body.lng === "number") {
    url.searchParams.set("x", String(body.lng));
    url.searchParams.set("y", String(body.lat));
  }

  try {
    const r = await fetch(url, { headers: { Authorization: `KakaoAK ${key}` } });
    if (!r.ok) {
      // 키 내용은 절대 돌려주지 않는다
      console.error("kakao", r.status, (await r.text()).slice(0, 200).replace(/[0-9a-f]{32}/gi, "***"));
      return json({ error: r.status === 401 || r.status === 403 ? "카카오 키 설정을 확인해 주세요 (허용 IP 제한 등)" : "카카오 검색이 잠시 안 돼요" }, 502);
    }
    const data = await r.json() as { documents: KakaoDoc[] };
    const places = data.documents.map((d) => ({
      kakaoId: d.id,
      name: d.place_name,
      cat: catOf(d.category_group_code, `${d.place_name} ${d.category_name}`),
      category: d.category_name.split(" > ").slice(-1)[0],
      address: d.road_address_name || d.address_name,
      lat: Number(d.y),
      lng: Number(d.x),
    })).filter((p) => p.lat >= 32.5 && p.lat <= 39 && p.lng >= 123.5 && p.lng <= 132);
    return json({ places });
  } catch (e) {
    console.error(String(e));
    return json({ error: "카카오 검색이 잠시 안 돼요" }, 502);
  }
});
