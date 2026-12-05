import { Router } from "express";

import { createPushRouter } from "./push";
import { createSyncRouter } from "./sync";
import { createSyncProgressRouter } from "./sync-progress";
import { createTransitRouter } from "./transit";
import {
  createV1Context,
  MAX_ACTIVE_SYNC_SESSIONS,
  MAX_RIDERS_PER_SYNC_SESSION,
  NEXUS_CHANGE_COOLDOWN_MS,
  type V1RouterDeps,
} from "./v1-context";

export {
  MAX_ACTIVE_SYNC_SESSIONS,
  MAX_RIDERS_PER_SYNC_SESSION,
  NEXUS_CHANGE_COOLDOWN_MS,
  type V1RouterDeps,
};

export function createV1Router(deps: V1RouterDeps): Router {
  const router = Router();
  const ctx = createV1Context(deps);

  router.use(createTransitRouter(ctx));
  router.use(createSyncRouter(ctx));
  router.use(createSyncProgressRouter(ctx));
  router.use(createPushRouter(ctx));

  return router;
}
