import { createApp } from './app.js';
import { createDatabase, seedDemoData } from './db.js';

const PORT = Number(process.env.PORT || 4000);
const db = createDatabase();
seedDemoData(db);

const app = createApp(db);
app.listen(PORT, () => {
  console.log(`\n  ERP Purchase & Production Workflow running at http://localhost:${PORT}\n`);
});
