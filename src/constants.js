import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKSPACE = 'specs-driven';
export const MARKER = '<!-- specs-driven-kit:managed -->';
export const SCREEN_LINES = 70;
export const TOOLS = ['claude', 'codex', 'kiro', 'cursor'];

export const AREAS = {
  web: { file: 'web-frontend', template: 'web-frontend.md' },
  backend: { file: 'backend-api', template: 'backend-api.md' },
  db: { file: 'database', template: 'database.md' },
  mobile: { file: 'mobile', template: 'mobile.md' },
};

export const DEFAULT_MODULES = {
  web: 'apps/web',
  backend: 'apps/api',
  db: 'db',
  mobile: 'apps/mobile',
};

export const CORE_SKILLS = [
  'spec-change',
  'test-writer',
  'implementer',
  'reviewer',
  'fix',
  'parallel-batch',
  'init',
];

export const LEGACY_SKILLS = ['debug-fix', 'hotfix', 'pr-evidence'];

export const AREA_SKILLS = {
  web: ['add-web-page'],
  backend: ['add-api-endpoint'],
  db: ['add-db-migration'],
  mobile: ['add-mobile-screen'],
};

export const COMMANDS = ['sdk', 'init', 'ask', 'new', 'code', 'check', 'fix', 'done'];

export const PLATFORMS = {
  frontend: { label: 'Frontend web', areas: ['web'] },
  backend: { label: 'Backend', areas: ['backend', 'db'] },
  fullstack: { label: 'Fullstack web', areas: ['web', 'backend', 'db'] },
  mobile: { label: 'Mobile', areas: ['mobile'] },
};

export const TOOL_LABELS = { claude: 'Claude Code', cursor: 'Cursor', codex: 'Codex', kiro: 'Kiro' };

export const LABELS = [
  ['plan-approved', '0E8A16', 'Owner approved the plan'],
  ['tests-approved', '1D76DB', 'Owner approved the failing tests'],
  ['hotfix', 'D93F0B', 'Hotfix path'],
  ['lint-config-approved', 'FBCA04', 'Owner approved a lint config change'],
  ['agent-ready', '5319E7', 'Agent may work on this issue'],
];

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PLACEHOLDER = /<[A-Z][A-Z0-9_]*>/;
export const PROPOSAL_HEADINGS = ['## Goal', '## Out of scope', '## Must not change'];
export const DESIGN_HEADINGS = ['## Files', '## Interfaces', '## Verify', '## Risks'];
