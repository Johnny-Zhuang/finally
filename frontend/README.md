# FinAlly frontend

Next.js, TypeScript and Tailwind. The production build is a static export in `out/`, served by FastAPI.

```bash
npm ci
npm run dev     # http://localhost:3000, proxies /api to http://localhost:8001 (override with BACKEND_URL)
npm test        # Vitest and React Testing Library
npm run lint    # ESLint and tsc
npm run build   # static export to out/
```

- `lib/priceFeed.ts`: EventSource, connection status and price history since page load
- `lib/hooks.ts`: server state and its refresh rules
- `components/Terminal.tsx`: puts the panels together
