import config from "@baybound/bart-config/eslint";

// public/map holds MapLibre's copied worker bundle (scripts/copy-map-worker.mjs).
export default [...config, { ignores: ["public/map/**"] }];
