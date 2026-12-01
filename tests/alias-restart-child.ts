// A cold session after editing a checkbox: inherit the parent's temporary HOME.
import { applyAll } from '../src/apply.ts';
import { loadConfig } from '../src/config.ts';

const cfg = loadConfig();
const discovery = JSON.parse(process.argv[2]!);
const registered = new Map<string,string[]>();
await applyAll({
 registerProvider(name, c) { registered.set(name,c.models.map(m=>m.id)); },
 unregisterProvider(name) { registered.delete(name); },
} as never, cfg, discovery);
console.log(JSON.stringify(registered.get('openai') ?? []));
