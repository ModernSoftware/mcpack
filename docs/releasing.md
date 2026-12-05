# Stage and approve an npm release

Package: [`@modern-software/mcpack`](https://www.npmjs.com/package/@modern-software/mcpack),
public under Apache-2.0. GitHub organization: `ModernSoftware`; npm scope/account:
`modern-software`. Release commits go through a PR and CI. Merging does not publish.

## Prepare v0.10.0

The release PR sets `package.json` and both root version fields in `package-lock.json`
to `0.10.0` and updates the changelog, [release notes](releases/v0.10.0.md) and
upgrade guidance. It does not tag, stage or publish. After merge:

1. Wait for main CI, Support Desk, container and Forge integration checks to pass.
2. Run **Release candidate** on the intended main revision. Inspect the installed-package
   test, tarball, SHA256SUMS, COMMIT, VERSION and benchmark artifact. This workflow
   never publishes. Confirm VERSION is `0.10.0` and retain the COMMIT SHA.
3. Confirm `0.10.0` is not already published or staged on npm. Public versions can
   be checked with `npm view @modern-software/mcpack versions --json`; a maintainer
   checks private staging with `npm stage list @modern-software/mcpack`. Never
   overwrite or re-stage an existing version.
4. Tag the reviewed main commit. Compare `git rev-parse HEAD` with the candidate's
   COMMIT before tagging; if main moved, rerun the candidate workflow for that revision.

```sh
git switch main
git pull --ff-only
git rev-parse HEAD
# Continue only when HEAD matches the reviewed candidate's COMMIT:
git tag -a v0.10.0 -m "MCPack 0.10.0"
git push origin v0.10.0
```

Watch **Actions → Stage npm release**. Pushed `v*` tags trigger validation; only the
following version forms are accepted:

| Package version  | Required Git tag  | npm dist-tag |
| ---------------- | ----------------- | ------------ |
| `0.10.0`         | `v0.10.0`         | `latest`     |
| `0.11.0-alpha.1` | `v0.11.0-alpha.1` | `alpha`      |

Other prerelease forms (beta/rc), build metadata, mismatches and publication from a
branch are rejected. The commit must be contained in `origin/main`. Lockfile versions
must match the package. The validator selects the channel; the tag is never used to
rewrite package metadata. Manual workflow dispatch is useful only when run against
the exact version tag; dispatching main cannot publish.

For subsequent versions, use a new preparation branch and `npm version VERSION
--no-git-tag-version`, update release notes, then merge the PR before tagging.
A non-prerelease version is routed to `latest`; 0.x does not promise 1.0 API stability.

## Trusted publisher configuration

The existing npm trusted publisher continues to use:

| Field             | Value                                       |
| ----------------- | ------------------------------------------- |
| Organization/user | `ModernSoftware`                            |
| Repository        | `mcpack`                                    |
| Workflow filename | `publish.yml`                               |
| Environment       | Blank; the workflow declares no environment |
| Allow npm publish | **Unchecked**; staging remains allowed      |

Do not enable direct publishing or add an npm token just for this release. The
workflow retains short-lived OIDC credentials (`id-token: write`) and pins npm
11.15.0 for staging. Updating the workflow display name does not change its filename
or the trust configuration. Publication jobs are serialized and not cancelled midway.

## Approve the staged package

A green staging run means **staged, not published**. Open npm's **Staged Packages**,
verify version, `latest`/`alpha` channel, contents and source/provenance information,
then approve with maintainer 2FA. Alternatively, using npm 11.15.0+ locally:

```sh
npm login
npm stage list @modern-software/mcpack
npm stage view <stage-id>
npm stage download <stage-id>
# Review before approving:
npm stage approve <stage-id>
```

The channel is selected when staged, not changed during approval. Keep approval
credentials and commands out of CI. If a workflow fails after staging may have
succeeded, inspect staged/published versions before retrying. A staged version
reserves its number; do not move a tag or approve an unrelated artifact to unblock CI.
Reject a bad candidate through npm's review flow and use a new version for fixes.

After approval:

```sh
npm view @modern-software/mcpack@0.10.0 version
npm view @modern-software/mcpack dist-tags --json
```

Install the exact version in a clean consumer and exercise Node/Python and both
transports. Use [the prepared notes](releases/v0.10.0.md) for a GitHub release on
`v0.10.0` after registry approval; the tag workflow does not create a GitHub release.
Update Support Desk, Forge/native exports and gas-demo pins/lockfiles in separate PRs. Keep a
source-built integration path to validate future library changes before publication.
An npm release does not deploy your AWS service; rebuild and deploy the reviewed
application image separately.

## Documentation and artifacts

npm renders the packaged README. Its package and Forge links, security/capacity
summary and roadmap therefore also reach registry readers. The tarball includes
compiled JS/types, the Python runner, small examples, docs, CHANGELOG, SECURITY,
LICENSE and NOTICE. The Support Desk lab is repository-only. Interpreters and
application dependencies are not bundled. Source documentation can evolve after
publication; the approved tarball remains immutable.

## v0.10.0 review checklist

- Package and both root lockfile version fields agree on `0.10.0`; no consumer
  lockfile pretends that the unpublished version already exists.
- Current CI covers Linux/Windows Node 22/24, installed-package stdio and HTTP,
  Node/Python identity and JWT cases, Forge integration, container smoke and Support Desk.
- Root dependency audit, formatting, type checks and release checks pass. Separate
  example/Forge dependencies retain their own audits and remediation work.
- Review the packaged JWT/identity guides and labs, Python runner and public types;
  credential files, `.jwt-lab`, build/test scratch and node_modules must not ship.
- The December 5 Cognito result is user-run M2M acceptance. It does not claim
  customer login/delegation, live provider renewal, Google/Okta acceptance or a full
  production deployment security review.
- Keep the existing trusted-publisher/staged-approval workflow and security gates.

References: [trusted publishing](https://docs.npmjs.com/trusted-publishers/),
[staged publishing](https://docs.npmjs.com/staged-publishing/).
