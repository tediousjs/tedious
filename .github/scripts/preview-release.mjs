// Runs semantic-release in dry-run mode and writes what it would release to
// the job summary. Sets the `version` output, which stays empty if there is
// nothing to release. Used by `.github/workflows/publish.yml`.

import { appendFileSync } from 'node:fs';
import semanticRelease from 'semantic-release';

const result = await semanticRelease({
  dryRun: true,
  // Leave out the npm and GitHub plugins. They only publish, but would check
  // their credentials first, and this job has none for npm.
  plugins: [
    '@semantic-release/commit-analyzer',
    '@semantic-release/release-notes-generator'
  ]
});

let summary;
if (result) {
  const { lastRelease, nextRelease, commits } = result;

  summary = [
    `# Next release: ${nextRelease.version}`,
    `A **${nextRelease.type}** release after ${lastRelease.version}, published to the \`${nextRelease.channel ?? 'latest'}\` dist-tag.`,
    nextRelease.notes,
    `<details><summary>All commits since ${lastRelease.gitTag} (${commits.length})</summary>`,
    commits.map(({ commit, subject }) => `- ${commit.short} ${subject}`).join('\n'),
    '</details>'
  ].join('\n\n');
} else {
  summary = `# Nothing to release\n\nEither no commit since the last release calls for a new version, or \`${process.env.GITHUB_REF_NAME}\` is not a release branch or has new commits. See the job log.`;
}

appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
appendFileSync(process.env.GITHUB_OUTPUT, `version=${result ? result.nextRelease.version : ''}\n`);
