// Offline structural guard: never triggers a workflow or builds an image.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const release=readFileSync('.github/workflows/release.yml','utf8');
const ci=readFileSync('.github/workflows/ci.yml','utf8');
const dockerHub=readFileSync('.github/workflows/docker-publish.yml','utf8');
const releaseJobs=release.split(/^  (?=verify:|regression:|publish:)/m);
const job=name=>{
  const fragment=releaseJobs.find(s=>s.startsWith(`${name}:\n`));
  assert(fragment,`missing ${name} release job`);
  return fragment;
};
const verify=job('verify'),regression=job('regression'),publish=job('publish');
assert.match(publish,/needs: \[verify, regression\]/);
for(const [name,body] of [['verify',verify],['regression',regression],['publish',publish]]){
  assert.match(body,/git rev-parse HEAD\)" = "\$GITHUB_SHA"/,`${name} must check the exact revision`);
  assert.match(body,/git rev-parse "\$GITHUB_REF\^\{commit\}"/,`${name} must peel the triggering tag to its commit`);
  assert.match(body,/persist-credentials: false/,`${name} must not retain checkout credentials`);
}
for(const command of ['npm run test:e2e','npm run test:resume','npm run test:oidc','npm run test:ui',
  'npm run test:resume-ui','scripts/verify-review-integration.sh','scripts/test-review-migration.mjs',
  'integrations/mcp/test.mjs','integrations/mcp/transport.test.mjs'])
  assert(regression.includes(command),`release regression is missing ${command}`);
assert.match(regression,/node-version: 22/);
assert.match(verify,/node: \['20', '22'\]/);
assert.match(verify,/node scripts\/check-release-contract\.mjs/);
assert.match(ci,/node scripts\/check-release-contract\.mjs/);
for(const [name,body] of [['ci',ci],['release',regression]]){
  assert.match(body,/--save-exact playwright@1\.56\.1/,`${name} browser QA must use the pinned version`);
  assert.doesNotMatch(body,/--no-fund playwright\s*\n/,`${name} must not float Playwright`);
}
assert.match(publish,/push: true/, 'publication must remain explicitly dependent on gated publish job');

// Optional Docker Hub publishing must meet the same exact-head prerequisites.
// Keep its explicit fork opt-in on every job, including the prerequisite jobs,
// so the ordinary main push does not start expensive release verification.
const dockerHubJobs=dockerHub.split(/^  (?=verify:|regression:|publish:)/m);
const dockerJob=name=>{
  const fragment=dockerHubJobs.find(s=>s.startsWith(`${name}:\n`));
  assert(fragment,`missing Docker Hub ${name} job`);
  return fragment;
};
const hubVerify=dockerJob('verify'),hubRegression=dockerJob('regression'),hubPublish=dockerJob('publish');
const optIn="vars.PATZER_DOCKER_PUBLISH == 'true' && vars.PATZER_DOCKER_IMAGE != ''";
for(const [name,body] of [['verify',hubVerify],['regression',hubRegression],['publish',hubPublish]]){
  assert(body.includes(optIn),`Docker Hub ${name} must retain explicit fork opt-in`);
  assert.match(body,/git rev-parse HEAD\)" = "\$GITHUB_SHA"/,`Docker Hub ${name} must verify exact HEAD`);
  assert.match(body,/persist-credentials: false/,`Docker Hub ${name} must not persist checkout credentials`);
}
assert.match(hubPublish,/needs: \[verify, regression\]/);
assert.match(hubVerify,/node: \['20', '22'\]/);
for(const command of ['npm ci','node scripts/check-release-contract.mjs','npm run typecheck','npm test','npm run build'])
  assert(hubVerify.includes(command),`Docker Hub compatibility verification is missing ${command}`);
for(const command of ['npm run test:e2e','npm run test:resume','npm run test:oidc','npm run test:ui',
  'npm run test:resume-ui','scripts/verify-review-integration.sh','scripts/test-review-migration.mjs',
  'integrations/mcp/test.mjs','integrations/mcp/transport.test.mjs'])
  assert(hubRegression.includes(command),`Docker Hub regression is missing ${command}`);
assert.match(hubRegression,/--save-exact playwright@1\.56\.1/);
assert.match(hubPublish,/push: true/);
assert.match(hubPublish,/images: \$\{\{ vars.PATZER_DOCKER_IMAGE \}\}/);
assert.match(hubPublish,/platforms: linux\/amd64/);
console.log('PASS: exact-head tagged/Docker Hub release prerequisites, fork opt-in and pinned browser QA contract');

// The modern test toolchain requires Node 22. Production runtime compatibility
// is still a real matrix gate on compiled code plus native SQLite migrations.
const marathon=readFileSync('.github/workflows/marathon-compatibility.yml','utf8');
const dockerfile=readFileSync('Dockerfile','utf8');
for(const [name,body] of [['CI',ci],['release',verify],['Docker Hub',hubVerify],['Marathon',marathon]]){
  const buildAt=body.indexOf('npm run build');
  const runtimeAt=body.indexOf('node-version: ${{ matrix.node }}');
  const prodAt=body.indexOf('npm ci --omit=dev --workspace=server');
  assert.match(body,/node-version: '22'/,name+' must build with Node22');
  assert(buildAt>=0&&runtimeAt>buildAt&&prodAt>runtimeAt,name+' must build before production-only runtime install');
  assert(body.indexOf('node scripts/test-review-migration.mjs',prodAt)>prodAt,name+' must execute compiled migrations on the selected runtime');
  assert(body.indexOf('node scripts/marathon-compiled-runtime.mjs',prodAt)>prodAt,name+' must boot the compiled application on the selected production runtime');
}
assert.match(dockerfile,/FROM node:22-bookworm-slim AS builder/);
assert.match(dockerfile,/FROM node:20-bookworm-slim AS prod-deps/);
assert.match(dockerfile,/FROM node:20-bookworm-slim AS runtime/);
console.log('PASS: Node22 build and Node20/22 production runtime split');

// The existing non-publishing CI image build must exercise the local artifact,
// rather than only checking the host build or a mutable registry tag.
const ciDocker=ci.split(/^  docker:\n/m)[1];
assert(ciDocker,'CI Docker job missing');
assert.match(ciDocker,/push: false/);
assert.match(ciDocker,/load: true/);
assert.match(ciDocker,/bash scripts\/check-docker-image\.sh "\$\(docker image inspect --format '\{\{\.Id\}\}' patzer:ci\)"/);
const imageProbe=readFileSync('scripts/check-docker-image.sh','utf8');
assert.match(imageProbe,/--pull never --network none --restart no/);
assert.match(imageProbe,/--volumes-from "\$first"/);
assert.match(imageProbe,/node --input-type=module - fresh/);
assert.match(imageProbe,/node --input-type=module - reused/);
console.log('PASS: non-publishing CI image identity and disposable-volume smoke contract');

// The local-only Marathon branch must have an actual non-publishing image
// gate, not rely on the main-branch CI trigger. These are static assertions;
// only future successful runner executions are image compatibility evidence.
const marathonImage=marathon.split(/^  image:\n/m)[1];
assert(marathonImage,'Marathon image job missing');
assert.match(marathon,/branches: \[marathon\/audits-20261208\]/);
for(const path of ['Dockerfile','.dockerignore','docker-compose*.yml','scripts/check-compose-contract.mjs','scripts/check-docker-image.sh','scripts/docker-runtime-probe.mjs','scripts/check-docker-offline-learning.sh','scripts/docker-offline-learning-probe.mjs'])
  assert(marathon.includes("'"+path+"'"),'Marathon image changes must trigger verification: '+path);
assert.match(marathonImage,/platform: linux\/amd64/);
assert.match(marathonImage,/platform: linux\/arm64/);
assert.match(marathonImage,/runner: ubuntu-24\.04-arm/);
assert.match(marathonImage,/machine: aarch64/);
assert.doesNotMatch(marathonImage,/docker\/setup-qemu-action/);
assert.match(marathonImage,/max-parallel: 1/);
assert.match(marathonImage,/git rev-parse HEAD\)" = "\$GITHUB_SHA"/);
assert.match(marathonImage,/persist-credentials: false/);
assert.match(marathonImage,/push: false/);
assert.match(marathonImage,/load: true/);
assert.match(marathonImage,/node scripts\/check-compose-contract\.mjs/);
assert.match(marathonImage,/org\.opencontainers\.image\.revision=\$\{\{ github\.sha \}\}/);
assert.match(marathonImage,/\.Os\}\}\/\{\{\.Architecture/);
assert.match(marathonImage,/bash scripts\/check-docker-image\.sh "\$image"/);
assert.doesNotMatch(marathonImage,/push: true|docker\/login-action|secrets\./);
console.log('PASS: exact-branch non-publishing native AMD64/ARM64 candidate image contract');

// No-model journey uses the same locally built immutable image and disposable network-none runtime.
assert.match(marathonImage,/bash scripts\/check-docker-offline-learning\.sh "\$image"/);
assert.match(ciDocker,/bash scripts\/check-docker-offline-learning\.sh /);
const offlineProbe=readFileSync('scripts/check-docker-offline-learning.sh','utf8');
assert.match(offlineProbe,/--pull never --network none --restart no/);
assert.match(offlineProbe,/--env ENGINE_BACKEND=local/);
assert.match(offlineProbe,/docker exec -i "\$id" node --input-type=module - < "\$probe"/);
assert.doesNotMatch(offlineProbe,/--privileged|--volumes-from|--publish|docker pull|docker push/);
console.log('PASS: bounded offline no-model image journey contract');
