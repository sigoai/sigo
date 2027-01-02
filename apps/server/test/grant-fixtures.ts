import type { Miniflare, WorkerOptions } from "miniflare";

// An isolated, non-routed Worker holds the same internal grant RPC as the API. Synthetic
// rows inserted by fixtures must go through explicit baseline/review, never lazy trust.
export const grantFixtureWorker = {
  name: "grant-fixture",
  modules: true,
  compatibilityDate: "2026-02-01",
  durableObjects: {
    ROOMS: { className: "CollabRoom", scriptName: "sigo-server", useSQLite: true },
    STORE: { className: "WorkspaceStore", scriptName: "sigo-server", useSQLite: true },
    GRANTS: { className: "WorkspaceGrants", scriptName: "sigo-server", useSQLite: true },
  },
  script: `export default {async fetch(request,env){
 const {id,operation,token,actor,subject,applied}=await request.json();
 const journal=env.GRANTS.getByName(id);
 if(operation==="repair"||operation==="install"){try{return Response.json(await journal[operation](id,JSON.parse(subject)));}catch(error){return new Response(error.message,{status:409});}}
 if(operation==="disposeBranch"){try{await journal.disposeBranch(id,subject);return new Response("ok");}catch(error){return new Response(error.message,{status:409});}}
 if(operation==="captureDuringUpload" || operation==="captureAfterDrain"){
 let snapshot;
 await env.STORE.getByName(id).registerCollabAttachment(id,{attachmentId:operation,r2Key:operation},async()=>{
 snapshot=journal.capture(id);
 if(operation==="captureAfterDrain")await new Promise(resolve=>setTimeout(resolve,25));
 else await snapshot;
 });
 return Response.json(await snapshot);
 }
 if(operation==="capture")return Response.json(await journal.capture(id));
 if(operation==="captureForBackup"){
   try{return Response.json(await journal.capture(id,10000));}
   catch(error){return Response.json({error:error.message});}
 }
 if(operation==="rebuild"){
  const {point,frozen,fault,older}=JSON.parse(subject);
  const candidate=await journal.recovery(id,{...frozen,type:"candidate"});
  if(older){
   point.tables=point.tables.filter(t=>!older.tables.includes(t.name));
   point.tables.find(t=>t.name==="schema_migrations").rows-=older.migrations.length;
  }
  // Reuse a captured Yjs body as the old Project room in this historical point.
  const retired=older?.retiredProject;
  if(retired){
   const original=point.rooms.find(room=>room.roomId==="task-description:first");
   point.rooms.push({...original,roomId:"project-brief:"+retired});
   point.tables.find(t=>t.name==="ws_rooms").rows++;
  }
  if(fault==="history")point.tables.find(t=>t.name==="collab_revisions").rows=1;
  const read=async (name,offset,roomId)=>{
   if(fault==="history"&&name==="collab_revisions")return [{
   id:"lost",room_id:point.rooms[0].roomId,entity_type:"task",entity_id:"first",
   revision_number:1,schema_version:2,body_json:null,r2_key:"workspaces/"+id+"/revisions/lost.json",
   title:null,byte_length:50,editors_json:"[]",cause:"start",restored_from_id:null,name:null,
   changes_json:null,created_at:1,restored_from_created_at:null,superseded:0}];
   const source=retired&&roomId==="project-brief:"+retired?"task-description:first":roomId;
   const object=source?env.ROOMS.getByName(id+"/"+source):env.STORE.getByName(id);
   const rows=await object.readRecoverySlice(point.pointId,name,offset);
   if(older&&!roomId){
    if(retired&&name==="ws_rooms")rows.push({...rows.find(row=>row.room_id==="task-description:first"),
      room_id:"project-brief:"+retired,entity_id:retired,entity_type:"project"});
    if(retired&&name==="projects")rows[0].brief_markdown="Outdated projection";
    if(name==="schema_migrations")return rows.filter(row=>!older.migrations.includes(row.namespace+"/"+row.version));
    for(const row of rows){
     for(const column of older.columns[name]??[])delete row[column];
     if(name==="task_statuses"&&row.id==="status_planned"){row.name="Planned";row.name_key="planned";}
    }
   }
   if(fault==="gap"&&name==="schema_migrations")rows.find(row=>row.namespace==="tasks").version=99;
   if(fault==="migration"&&name==="schema_migrations")rows[0].name="unreviewed";
   if(fault==="number"&&name==="tasks")rows[0].number=2048;
   if(fault==="tree"&&name==="tasks"){rows[0].parent_task_id="missing";rows[0].sub_task_order_key="a0";}
   if(fault==="body"&&(name==="collab_update_log"||name==="collab_snapshot"))return [];
   return rows;
  };
  try {return Response.json(await env.STORE.getByName(candidate.bindingId).rebuildCandidate(frozen,
    {...point,environment:"test",digest:"a".repeat(64),files:[]},read));}
  catch(error){return new Response(error.message,{status:409});}
 }
 if(operation==="eraseRoom"){await env.ROOMS.getByName(id+"/"+subject).purgeStorage();return Response.json(true);}
 if(operation==="register"){await env.STORE.getByName(id).registerRoom(JSON.parse(subject));return Response.json(true);}
 if(operation==="slice"){const {pointId,table,roomId}=JSON.parse(subject);
 const object=roomId?env.ROOMS.getByName(id+"/"+roomId):env.STORE.getByName(id);
 const rows=await object.readRecoverySlice(pointId,table,0);
 return new Response(JSON.stringify(rows,(_,v)=>v instanceof ArrayBuffer?btoa(String.fromCharCode(...new Uint8Array(v))):v));}
 if(operation==="recovery"){try { return Response.json(await journal.recovery(id, JSON.parse(subject))); }catch(error){return new Response(error.message,{status:409});}}
 if(operation==="rooms"){try{return Response.json(await env.STORE.getByName(id).listRooms());}catch{return new Response("isolated",{status:409});}}
 if(operation==="setMemberPaused")return Response.json(await journal.setMemberPaused(id,subject,applied));
 if(operation==="current")return Response.json(Boolean(await journal.current(id)));
 if(operation==="finish"){
 const proposal=await journal.proposal(id);
 try {await journal.finish(id,token,applied??true,proposal?.digest);} catch(error){return new Response(error.message,{status:409});}
 return new Response("ok");
 }
 if(operation==="evidence")return Response.json(await journal.evidence(id));
 const result=await journal.begin(id,operation,actor??null,subject);
 return new Response(result,{status:result?200:409});
 }}`,
} satisfies WorkerOptions;

const workers = new WeakMap<object, Miniflare>();
export function bindGrantFixtures(d1: object, worker: Miniflare) {
  workers.set(d1, worker);
}
export async function grantRpc(
  d1: object,
  id: unknown,
  operation: string,
  options: {
    actor?: string | null;
    subject?: string | undefined;
    token?: string;
    applied?: boolean | undefined;
  } = {},
) {
  const worker = workers.get(d1);
  if (!worker) throw new Error("Grant fixture requires a Service");
  const fixture = await worker.getWorker("grant-fixture");
  const response = await fixture.fetch("https://fixture.test/", {
    method: "POST",
    body: JSON.stringify({ id, operation, ...options }),
  });
  if (!response.ok)
    throw new Error("Grant fixture failed: " + operation + " " + (await response.text()));
  return response.text();
}
export async function certifyGrantChange(d1: object, id: unknown, write: () => Promise<unknown>) {
  const token = await grantRpc(d1, id, "reviewedRepair");
  await write();
  await grantRpc(d1, id, "finish", { token });
}

export async function certifyBaseline(d1: object, id: string) {
  const token = await grantRpc(d1, id, "baseline");
  await grantRpc(d1, id, "finish", { token });
}

export function fixtureGrants(d1: object) {
  return () => ({
    current: async (id: string) => (await grantRpc(d1, id, "current")) === "true",
    begin: (id: string, operation: string, actor: string | null, subject?: string) =>
      grantRpc(d1, id, operation, { actor, subject }),
    finish: async (id: string, token: string, applied?: boolean) => {
      await grantRpc(d1, id, "finish", { token, applied });
    },
  });
}
