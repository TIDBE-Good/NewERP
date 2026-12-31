import { createApp } from './app.js';
import { createDatabase, seedDemoData } from './db.js';
import { seedRawMaterialList } from './rawMaterialList.js';
import { restoreWhatsAppLinks } from './whatsapp.js';

const PORT = Number(process.env.PORT || 4000);
const db = createDatabase();
seedDemoData(db);
const addedRaw = seedRawMaterialList(db);
if (addedRaw) console.log(`  Added ${addedRaw} raw materials from the raw materials & feedstocks list.`);

const app = createApp(db);
app.listen(PORT, () => {
  console.log(`\n  ERP Purchase & Production Workflow running at http://localhost:${PORT}\n`);
  restoreWhatsAppLinks(); // reconnect everyone who linked their WhatsApp before
});
