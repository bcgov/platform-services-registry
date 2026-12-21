const BATCH_SIZE = 100;

const legacyVersionFilter = {
  $or: [{ agreementVersion: 1 }, { agreementVersion: null }],
};

export const up = async (db) => {
  const Billings = db.collection('PublicCloudBilling');

  const filter = {
    signed: false,
    approved: false,
    ...legacyVersionFilter,
  };

  const count = await Billings.countDocuments(filter);

  console.log(`DEVXT-3157: Found ${count} unsigned v1 eMOU agreements to migrate.`);

  let migrated = 0;

  while (true) {
    const billings = await Billings.find(filter, {
      projection: { _id: 1 },
    })
      .limit(BATCH_SIZE)
      .toArray();

    if (billings.length === 0) break;

    const result = await Billings.updateMany(
      {
        _id: { $in: billings.map((billing) => billing._id) },
        signed: false,
        approved: false,
        ...legacyVersionFilter,
      },
      {
        $set: {
          agreementVersion: 2,
          updatedAt: new Date(),
        },
      },
    );

    migrated += result.modifiedCount;
  }

  console.log(`DEVXT-3157: Migrated ${migrated} unsigned eMOU agreements to v2.`);
};

export const down = async () => {
  throw new Error('DEVXT-3157 cannot be automatically rolled back. Restore from a database backup if necessary.');
};
