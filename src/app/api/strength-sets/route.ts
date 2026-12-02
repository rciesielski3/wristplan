import { getDb } from "../../../lib/db";
import { getEnv } from "../../../lib/env";
import { handleStrengthExport } from "../../../modules/activities";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = (request: Request): Promise<Response> =>
  handleStrengthExport(request, { db: getDb, allowedHosts: getEnv().ALLOWED_HOSTS });
