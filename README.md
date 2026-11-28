# GamerLand PC · Portfolio Showcase

> This standalone demonstration uses fictional defaults and sample illustrations. Use fictional customer details when exploring it. Payments and contact links are simulated. The original production environment is independent of this copy.

A web application for running a computer repair workshop and online store. Customers can request repair appointments, track service orders, and browse the catalog. Staff can manage the workshop, inventory, sales, and payments from one dashboard.

**Stack** · React · Vite · Node.js · Express · SQLite · PDFKit

## Workflows

| Area | Capabilities |
| --- | --- |
| Customer portal (`/`) | Request appointments, register equipment, track repairs and orders, browse products, and review completed work. |
| Workshop dashboard (`/admin`) | Approve appointments or propose a new time, record diagnostics and repair milestones, attach evidence, and generate PDF receipts. |
| Store and inventory | Manage products and stock, reserve units for confirmed orders, and track pickup, local delivery, and shipment. |
| Payments and reporting | Record simulated payments, manage deposits and expenses, and review sales, inventory costs, and cash flow by period. |

Repair orders move through intake, work in progress, completion, and handoff. An order can contain multiple devices, each with its own diagnostics and repair timeline. Contact links demonstrate message prefilling with an inert destination. Customer reviews appear publicly after consent.

## Run locally

Install Node.js 20.19 or newer. Node.js 22 is recommended and matches CI. Run these commands from the repository root.

```sh
npm ci
npm run setup
npm run dev
```

Open the [customer portal](http://localhost:5178) or [staff dashboard](http://localhost:5178/admin). The setup script generates a local `ADMIN_PASSWORD` in `.env`. Use it to sign in to the dashboard. Vite serves the frontend on port `5178` and forwards API requests to Express on port `3001`.

To run the bundled frontend with Express, set `PUBLIC_URL=http://localhost:3001` in `.env` and run:

```sh
npm run build
npm start
```

The application is then available at [localhost:3001](http://localhost:3001). Restart the server after changing environment variables.

| Variable | Purpose |
| --- | --- |
| `ADMIN_PASSWORD` | Password for the staff dashboard. Use a unique value of at least 12 characters. |
| `PUBLIC_URL` | Base URL used for customer links. Keep this on localhost for the portfolio demo. |
| `DATA_DIR` | Directory for SQLite and uploaded files. Defaults to `data/`. |
| `PORT` | Express port. Defaults to `3001`. |
| `NODE_ENV` | Determines whether the server uses production settings. |

See [`.env.example`](.env.example) for the configuration template. Keep `.env`, order data, uploaded evidence, and backups out of Git. Treat private tracking links as credentials.

## Architecture

| Path | Responsibility |
| --- | --- |
| [`src/`](src/) | React screens and components for customers, store staff, and the shop. |
| [`server/`](server/) | Express routes, authentication, scheduling, repair and commerce workflows, uploads, and PDF generation. |
| [`tests/`](tests/) | Node.js tests for booking, repairs, inventory, payments, and other API workflows. |
| [`scripts/`](scripts/) | Local setup and backup commands. |
| [`docs/`](docs/) | Deployment, API, and staff workflow guides. |

## Checks and deployment

```sh
npm test
npm run build
npm run backup
```

The backup command copies both SQLite and uploaded evidence. Use it with fictional records and keep the output outside Git. A standalone container is available for local evaluation.

- [API reference](docs/API.md)
- [Local container](docs/RAILWAY.md)
- [Intake and simulated payments](docs/RECEPCION-Y-PAGOS.md)
- [Catalog and special orders](docs/CATALOGO-Y-ENCARGOS.md)
- [Scheduling and notifications](docs/AGENDA-Y-NOTIFICACIONES.md)
- [Validation checklist](docs/VALIDACION.md)
