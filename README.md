# Enversys Business Suite

One system for Enversys (STP, ETP, WTP, ZLD, OWC): **client → lead enquiry → proposal (cost sheet, site visit, revisions) → PO / SO won → project code → purchase → store → Markal manufacturing → dispatch → accounts**, plus employee attendance, location, tasks, expenses, performance and the Directors dashboard. Every cost is booked to a project code. The look follows www.enversys.com: white screens, brand green for actions, Montserrat and Inter type, and the Enversys logo.

## Quick start (demo)
```bash
cp .env.example .env          # set DATABASE_URL, SESSION_SECRET
npm install
npm run db:migrate && npm run db:seed
npm run dev                   # http://localhost:3000 — the OTP is shown on the login screen in demo mode
```

| Mobile | Person | What to look at |
|---|---|---|
| 9800000001 | Amol Gajare, Director | Directors dashboard, everything |
| 9800000007 | Rohit Shinde, Sales Engineer | Only his own leads and proposals |
| 9800000012 | Kiran Bhosale, Project Manager | Projects, team tasks, approving a field service report |
| 9800000015 | Prakash Gaikwad, Factory Manager | Manufacturing, manpower, store |
| 9800000027 | Mahesh Lokhande, Storekeeper | Store, material receipts, issues to jobs |
| 9800000022 | Shweta Kulkarni, Accounts | Accounts, SO billing, expense approvals |
| 9800000024 | Priya Wagh, HR | Employees, live map, performance |
| 9800000014 | Sachin More, Site Engineer (field) | Field view: attendance and tasks only |
| 9800000021 | Ajay Thorat, O&M Technician (field) | Field service with client OTP; MIDC Ranjangaon O&M site |
| 9800000028 | Sankalp Chahal, O&M Supervisor | All-sites O&M dashboard, ticket closure, requisition approval (also Vidya Murkute 9800000029, Rashika Chavan 9800000030, Akshay Pawar 9800000031, Akshay Jagdale 9800000032) |
| 9800000033 | Ganesh Shinde, O&M Field Operator | Daily site report, tickets, spares, requisitions, client reports |
| 9800000043 | Vikas Shelar, Dispatch In-charge | Requests dispatch clearance; dispatches once the PM approves |
| 9800000013 | Anjali Mehta, Project Manager | Design submission and client approval, dispatch clearance approval, stage tasks on My Dashboard |

## Features

| # | Requirement | Where |
|---|---|---|
| 1 | Client dashboard: total, new this month / year, active clients, proposals submitted recently | Clients |
| 2 | Lead received → customer register → lead details. Only the MD sees all leads; others see leads assigned to them | Lead Enquiries |
| 3 | Proposal flow: cost sheet → submission → site visit report with photos (if required) → revision → PO/WO win → PO/SO copy upload → project code. Only the MD sees all proposals; others see the ones they created or are assigned | Proposals |
| 4 | Purchase dashboard: project code → cost-sheet budget → purchase orders → material receipt register and bill receipts (paid / unpaid) | Purchase |
| 5 | Manufacturing: every job has a project code and project item code; daily manpower and who works on which project; material cost by type (MS/SS sheets, welding rods, grinding wheels, PPE, paint…), electricity, site admin; cost per item and per tonne; Tanks / Skid & Assembly / Other / OWC Skid & Assembly / Control Panels completed, in progress, new pending | Manufacturing |
| 6 | Store: material register, stock by location, low stock, delayed material, bills, receipt dates and challans with evidence | Store |
| 7 | Dispatch: material by project code, projects dispatched / pending, project item register (received / not received), challans with photos, bill, e-way bill, delivery challan, client received copy | Dispatch |
| 8 | Accounts: billed, unbilled as per PO, GST received and not received | Accounts |
| 9 | SO dashboard: won SOs, completed / in progress, due list: milestones → achieved → billed → unbilled → GST | Service Orders |
| 10 | Employee management: daily and monthly attendance, current location map (Google Maps links), time office, leave approval by manager | Employees, Time Office |
| 11 | Task management: assigned, completed, pending, lapsed | Tasks |
| 12 | Expenses with proof, approved by reporting manager and then accounts head | Expenses, Approvals |
| 13 | Performance matrix from daily and assigned tasks with evidence, DWRs and attendance; downloadable per employee | Performance |
| 14 | Field employees see only attendance and tasks; upload service report; transfer task; email updates; report sent to client after manager approval; client confirms completion with OTP on mobile and email | My Attendance, My Tasks |
| 15 | Directors dashboard: Sales (total, active, won leads, won amount PO + SO + WO) → Purchase orders → Supply orders → Work orders (total, completed, ongoing, received, due) → Procurement → People & admin → Manufacturing cost → Jobs, for any period | Directors Dashboard |
| 16 | Material control: a project buys only the items on its cost sheet. Anything extra needs an additional material requisition raised by Purchase and approved by a proposal head; on approval a draft PO is created. The stores material register lists received material only | Dispatch → Material requisitions + cost sheet, Material register |
| 18 | Installation & Commissioning: every dispatched project appears automatically; progress updates with photos and client-signed reports; handover report, handover certificate and appreciation certificate generated as Word files and emailed to the client; the project is completed only when both signed certificates are uploaded | Installation & Commissioning |
| 19 | O&M field operations: operator daily report (presence, water treated, energy, chemicals, water quality, plant status), spare register, material & service requisitions, operator and client tickets with downloadable resolutions, monthly and site visit reports downloaded or emailed to the client; all-sites dashboard (sites, present manpower, manpower and operation issues, tickets by operator / client, open / closed) for directors and O&M supervisors | O&M Operations, Directors Dashboard |
| 20 | Project stages & client updates: PO accepted → team assigned → design submitted / approved by the client → dispatch clearance approved → dispatched → delivered → each I&C stage (erection, commissioning, performance test…) → handover documents sent → completed. Every stage is sent to the client's contacts by email and WhatsApp, opens the next step's tasks for the people involved (PM, purchase, factory, dispatch, accounts, I&C engineer) and closes the previous ones. Material is dispatched only after the dispatch clearance is approved. Each employee's dashboard shows their projects, the stage reached and the next step; the Directors dashboard shows updates sent, failures, orders without a client contact and overdue stage tasks | Project → Stages & client updates, My Dashboard, Dispatch, Directors Dashboard |
| 21 | AI agents: **enquiry import** from Excel/CSV (column names recognised, duplicates and errors shown before anything is created) and a **follow-up agent** that messages each new enquiry on WhatsApp and email (up to 4 times, Mon–Sat 9–7, no prices, STOP opts out), reads replies (interested, quote request, site visit, later, not interested), notes capacity, site, timeline and decision maker on the lead and hands interested clients to the sales person with a task and a suggested reply. **Purchase agent**: RFQs to suggested suppliers by email and WhatsApp with a private quote link (rates, GST, make, delivery, terms, documents; no budget shown), reminders, quotations read from the purchase mailbox, side-by-side comparison with a recommendation and negotiation points, web search for new suppliers (added only after approval), and a draft PO at the quoted rates with 15 standard PO conditions that goes through the normal approval | Leads → Import enquiries / AI follow-up, Lead → AI follow-up tab, Purchase → RFQs & quotes / Suppliers, Directors Dashboard |
| 17 | Consumables (welding rods, grinding wheels, PPE, paint) per job, per project, per month and per financial year | Manufacturing → Consumables |

Also included from the first release: OTP login with PIN and device control, role & permission matrix editor, approval matrix, Word/Excel quote generation and email, revision compare, auto purchase requisition and draft POs, WO budget vs actual, job dossier ZIP, audit log, Excel exports, PWA install.

## Tests
`npm test` runs 65 tests against a separate test database. They cover the cost engine, role rules (MD-only lead visibility, field-staff restrictions), FY periods, document templates, the sales-to-project flow, purchase → GRN → bill → payment, stock checks on issue, dispatch and invoice limits, the field-service OTP flow, cost-sheet material control, I&C handover and completion, client updates at every stage, design approval, the dispatch clearance gate and stage tasks, enquiry import and the follow-up agent, RFQs, supplier quotes, offer comparison and PO drafting, O&M daily reports, spares, tickets and requisitions, two-step expenses, daily tasks and the performance score.

## Launch
- **Hosting:** `render.yaml` deploys the app and a PostgreSQL database on Render in one step. Any Node 20+ server with PostgreSQL 14+ also works. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).
- **Before real users:**
  - Set `DEMO_MODE=false`.
  - Connect MSG91 for OTP SMS. Client OTPs use the same gateway; DLT template registration takes 1–2 weeks.
  - Connect SMTP (Microsoft 365 / Google) so task updates and service reports reach clients.
  - Add persistent file storage.
  - Load real employees, clients and items.
- **Maps:** the live map uses OpenStreetMap tiles and links each person to Google Maps. A Google Maps API key is not required.

## Documentation
[Architecture](docs/ARCHITECTURE.md) · [Data model](docs/ERD.md) · [Permissions](docs/PERMISSIONS.md) · [Screens](docs/SCREENS.md) · [API](docs/API.md) · [Deployment](docs/DEPLOYMENT.md) · [User guide](docs/USER_GUIDE.md)
