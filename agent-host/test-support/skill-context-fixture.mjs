import fs from 'node:fs';
import path from 'node:path';

// Tests use a minimal host-state fixture: skill pins are persisted in Go via
// POST /assistant/runtime/turns/:turnId/skill-pins, and active skills live in Pi STATE.loadedSkills.
export function fixtureSkillContext(directory) {
  const file = path.join(directory, 'recorded-skill-pins.json');
  const load = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});
  const save = (state) => fs.writeFileSync(file, JSON.stringify(state));
  return {
    recordLoadedPin: async (entry, pin, turnId = '') => {
      const state = load();
      const key = `${entry.sessionId}::${turnId || 'default'}`;
      const list = state[key] || [];
      if (!list.some((p) => p.skillId === pin.skillId && p.versionId === pin.versionId && p.contentHash === pin.contentHash)) {
        list.push(structuredClone(pin));
      }
      state[key] = list;
      save(state);
      return { pins: structuredClone(list) };
    },
    readRecordedPins: (entry, turnId = '') => {
      const state = load();
      return structuredClone(state[`${entry.sessionId}::${turnId || 'default'}`] || []);
    },
  };
}

// Fake Go servers answer every host-state read the agent host makes per turn:
// enabled plugin packages and MCP servers.
export function serveEmptyHostState(req, res) {
  const pathname = new URL(req.url, 'http://fixture.local').pathname;
  if (req.method === 'GET' && pathname === '/api/plugins/packages/enabled') {
    res.end(JSON.stringify({ code: 0, data: { packages: [] } }));
    return true;
  }
  if (req.method === 'GET' && pathname === '/api/assistant/runtime/mcp-servers') {
    res.end(JSON.stringify({ code: 0, data: { fingerprint: 'empty', servers: [] } }));
    return true;
  }
  return false;
}
