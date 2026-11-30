// .env.local 에 Supabase 주소와 키가 있으면 실제 백엔드, 없으면 브라우저 저장 프로토타입을 쓴다.
// VITE_FORCE_MOCK=1 로 실행하면 키가 있어도 프로토타입 모드로 화면을 확인할 수 있다.
import { api as mockApi } from './mockApi';
import { api as supabaseApi } from './supabaseApi';

const hasSupabase = Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);
const forceMock = import.meta.env.VITE_FORCE_MOCK === '1';

export const api = hasSupabase && !forceMock ? supabaseApi : mockApi;
export { topicChangeStatus } from './rules';
