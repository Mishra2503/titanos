import { defineRailway, github, project, service } from "railway/iac";

export const partial = "titanos";

const source = () => github("Mishra2503/titanos", {
  branch: "codex/multiplatform-publishing",
  rootDirectory: "apps/web",
});

export default defineRailway(() => {
  const web = service("titanos-web", {
    source: source(),
    build: "npm run build:railway",
    preDeploy: "npm run migrate:railway",
    start: "npm run start:railway",
    healthcheck: "/api/healthz",
    healthcheckTimeout: 300,
  });
  const worker = service("titanos-social-worker", {
    source: source(),
    build: "npx prisma generate && npm run build:social-worker",
    start: "npm run start:social-worker:railway",
  });

  return project("TitanOS", {
    variables: { managed: false },
    resources: [web, worker],
  });
});
