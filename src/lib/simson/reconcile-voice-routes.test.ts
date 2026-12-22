import { vi, it, expect, afterEach } from 'vitest';
import { reconcileVoiceRoutes } from './reconcile-voice-routes';
const db = vi.hoisted(() => ({from:vi.fn()}));
vi.mock('@supabase/supabase-js',()=>({createClient:()=>db}));
afterEach(()=>{vi.unstubAllGlobals();vi.clearAllMocks()});
const env={SIMSON_LINE_SYNC:'yes', SIMSON_API_TOKEN:'fixture',NEXT_PUBLIC_SUPABASE_URL:'https://invalid.test',SUPABASE_SERVICE_ROLE_KEY:'fixture'};
const route='abcdef01-1234-5678-abcd-123456789abc';
const sender={phone_number_id:'123',business_id:'789',from:'+12025550121',inbound_media_route_id:route};
const row={id:'line',account_id:'acct',waba_id:'789',phone_number_id:'123',display_phone_number:'+1 202 555 0121',simson_inbound_media_route_id:null};
function setup(data:unknown[],items=[sender]){
  vi.stubGlobal('fetch',vi.fn(async()=>Response.json({items})));
  const q={select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),in:vi.fn(async()=>({data})),
    is:vi.fn().mockReturnThis(),update:vi.fn().mockReturnThis(),maybeSingle:vi.fn(async()=>({data:row}))};
  db.from.mockReturnValue(q);return q;
}
it('links the approved route only while the same connected row is still unbound',async()=>{
 const q=setup([row]);expect(await reconcileVoiceRoutes(env)).toEqual({linked:1,failed:0});
 expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/whatsapp/senders'),expect.objectContaining({redirect:'manual'}));
 expect(q.update).toHaveBeenCalledWith({simson_inbound_media_route_id:route});
 expect(q.eq).toHaveBeenCalledWith('account_id','acct');
 expect(q.is).toHaveBeenCalledWith('simson_inbound_media_route_id',null);
});
it('does not cross accounts, overwrite another route or ignore direction policy',async()=>{
 for (const data of [[row,{...row,account_id:'other'}],[{...row,waba_id:'987'}],[{...row,display_phone_number:'+12025550000'}],[{...row,simson_inbound_media_route_id:'other'}]]) {
  const q=setup(data);await reconcileVoiceRoutes(env);expect(q.update).not.toHaveBeenCalled();
 }
 const q=setup([row]);await reconcileVoiceRoutes({...env,SIMSON_VOICE_LINES:'{}'});expect(q.update).not.toHaveBeenCalled();
 const r=setup([row],[sender,sender]);await reconcileVoiceRoutes(env);expect(r.update).not.toHaveBeenCalled();
});
it('never sends a credential to a custom host or when disabled',async()=>{
 setup([row]);await reconcileVoiceRoutes({...env,SIMSON_API_BASE_URL:'https://other.invalid'});
 await reconcileVoiceRoutes({...env,SIMSON_LINE_SYNC:'no'});expect(fetch).not.toHaveBeenCalled();
});
