import { sharedConfig } from './inbox';

/**
 * Prints the link that opens the site with every comment on it, as the team.
 * The token is the inbox's, and stays after the # so it never reaches a server log.
 */
export function teamLink(options: { cwd?: string } = {}): string {
  const { inbox, origins, projectKey } = sharedConfig(options.cwd);
  const token = inbox && new URLSearchParams(new URL(inbox).hash.slice(1)).get('k');
  if (!token) throw new Error('no inbox link saved. Run: npx @githumbi/grabby share --rotate');
  const site = origins.find((o) => !o.startsWith('http://localhost')) ?? origins[0];
  if (!site) throw new Error('no site saved. Run: npx @githumbi/grabby share --origin https://your-site.com');
  const link = `${site}/?grabby=${encodeURIComponent(projectKey)}#grabby-team=${encodeURIComponent(token)}`;
  console.log(`\x1b[36m[grabby]\x1b[0m Your team link: ${link}`);
  console.log('This link is private: anyone who has it can read, answer and delete every comment. Don\'t send it to reviewers.');
  return link;
}
