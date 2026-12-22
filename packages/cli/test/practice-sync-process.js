/** practice-sync.js as a process that also follows a repository on this disk. */
import { main } from '../src/practice-sync.js';

await main(process.argv.slice(2), process.env, { allowFile: true });
