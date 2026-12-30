require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const User = require('./src/models/entities/userModel');

/**
 * Deletes all documents from every non-system collection in the connected MongoDB database
 * while preserving collection indexes.
 * @param {import('mongoose').mongo.Db} db
 * @returns {Promise<Array<{ collection: string, deletedCount: number }>>}
 */
async function clearAllCollections(db) {
  const collections = await db.listCollections().toArray();
  const targetNames = collections
    .map((c) => c.name)
    .filter((name) => name && !name.startsWith('system.'));

  const results = await Promise.all(
    targetNames.map(async (name) => {
      const res = await db.collection(name).deleteMany({});
      return { collection: name, deletedCount: res?.deletedCount ?? 0 };
    })
  );

  return results;
}

async function seed() {
  const mongoUri = process.env.MONGO_URI || 'mongodb://localhost:27017/answer-sheet-valuation';
  console.log('Connecting to MongoDB...');

  await mongoose.connect(mongoUri);
  console.log('Connected to MongoDB. Clearing all collections...');

  const cleared = await clearAllCollections(mongoose.connection.db);
  for (const { collection, deletedCount } of cleared) {
    console.log(` - Cleared ${collection}: ${deletedCount} document(s) removed`);
  }

  const adminEmail = 'admin@gmail.com';
  const adminPass = 'admin123';
  await User.create({
    role: 'ADMIN',
    email: adminEmail,
    password: await bcrypt.hash(adminPass, 10),
    name: 'System Administrator'
  });

  console.log('Database seeded successfully with the admin user only.');
  console.log(`ADMIN | ${adminEmail} | ${adminPass}`);

  await mongoose.disconnect();
}

if (require.main === module) {
  seed().catch(async (err) => {
    console.error('Error seeding database:', err);
    await mongoose.disconnect();
    process.exitCode = 1;
  });
}

module.exports = { clearAllCollections, seed };
