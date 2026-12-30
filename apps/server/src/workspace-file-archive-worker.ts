import { append, type ArchiveBindings } from "./workspace-file-archive.ts";

// Private service binding only. The live Service cannot read, replace or remove a stored object.
export default {
  async fetch(request: Request, env: ArchiveBindings) {
    if (request.method !== "PUT") return new Response(null, { status: 405 });
    try {
      return await append(request, env);
    } catch {
      return new Response(null, { status: 409 });
    }
  },
};
