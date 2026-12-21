import { afterEach, expect, it, vi } from 'vitest';
import { syncCrmVoice } from './sync-line';

afterEach(() => {vi.unstubAllEnvs(); vi.unstubAllGlobals();});

function setup() {
  vi.stubEnv('SIMSON_LINE_SYNC','yes');
  vi.stubEnv('SIMSON_API_BASE_URL','https://api-simson.architechlabs.in');
  vi.stubEnv('SIMSON_API_TOKEN','sdv1_fixture');
  vi.stubEnv('META_SYSTEM_USER_TOKEN','platform');
  const row = {id:'line',display_phone_number:'+12025550102',source:'partner_onboarding', simson_inbound_media_route_id:'inbound'};
  const q = {from:()=>q,select:()=>q,eq:()=>q,maybeSingle:async()=>({data:row})};
  const sender = {from:row.display_phone_number,business_id:'10',phone_number_id:'20',inbound_media_route_id:'inbound',sources:[{route_id:'route',media_source:'media:out'}]};
  const fetcher=vi.fn(async (_path:string,_init:RequestInit)=> Response.json({items:[sender]}));
  vi.stubGlobal('fetch',fetcher);
  return {q,row,sender,fetcher};
}

it('recognizes the partner line without transmitting a platform grant',async()=>{
  const {q,fetcher}=setup();
  expect(await syncCrmVoice(q as never,'account','10','20','platform')).toBe('configured');
  expect(await syncCrmVoice(q as never,'account','11','20','platform')).toBe('customer_grant_required');
  for (const [path,init] of fetcher.mock.calls) {
    expect(path).toMatch(/senders$/);
    expect(init.body).toBeUndefined();
  }
});
it('checks ownership on a delegated line and opts in to automatic SIP',async()=>{
  const {q,row,fetcher,sender}=setup();
  row.source='auto';
  fetcher.mockResolvedValue(Response.json({...sender,status:'configured'}));
  expect(await syncCrmVoice(q as never,'account','10','20','customer')).toBe('configured');
  expect(JSON.parse(String(fetcher.mock.calls[0][1].body))).toMatchObject({activate_sip:true,phone_number_id:'20',business_id:'10'});
});