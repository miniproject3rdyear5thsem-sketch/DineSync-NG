DineSync-NG Module 3 Frontend Hotfix 1

Fix:
- Replace render-time new Date().getFullYear() in both Client Component footers with the static project year (2026).
- This resolves the Next.js 16 prerender error reported during `next build`.

Apply from the repository root:
tar -xzf ~/Downloads/DineSync-NG-Module3-Frontend-Hotfix-1.tar.gz -C .

Then verify:
pnpm --filter customer build
pnpm --filter manager build

Run dev servers:
pnpm --filter customer dev --port 3000
pnpm --filter manager dev --port 3001

Do not add an extra `--` before `--port` for these scripts.
