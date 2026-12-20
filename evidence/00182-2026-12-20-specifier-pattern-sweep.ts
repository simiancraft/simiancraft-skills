// Compares the specifier pattern before and after 5bcd861 over every tracked source file.
import { readFileSync } from 'node:fs';
const before = /(?:from|import\s*\(|import|require\()\s*['"]([^'"]+)['"]/g;
const after = /(?:from|import\s*\(|import|require\s*\()\s*['"]([^'"]+)['"]/g;
const files = Bun.spawnSync(['git', 'ls-files', '-z', '*.ts', '*.tsx', '*.js', '*.mjs', '*.cjs', '*.jsx'])
  .stdout.toString().split('\0').filter(Boolean);
let differing = 0;
let total = 0;
for (const file of files) {
  const text = readFileSync(file, 'utf8');
  const a = [...text.matchAll(before)].map((m) => m[1]);
  const b = [...text.matchAll(after)].map((m) => m[1]);
  total += b.length;
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    differing++;
    const gained = b.filter((s) => !a.includes(s));
    const lost = a.filter((s) => !b.includes(s));
    console.log(`${file}: gained ${JSON.stringify(gained)} lost ${JSON.stringify(lost)}`);
  }
}
console.log(`${files.length} files, ${total} specifiers matched by the new pattern, ${differing} files whose match list differs`);
