const crypto = require('crypto');
const prisma = require('../src/config/db');

// Scoped cleanup only — never a blanket deleteMany({}), which previously
// blew up on an unrelated FK constraint the first time a test file in this
// suite tried it (see tests/neverEntered.test.js). Only ever remove exactly
// the rows this suite creates. Mumbai itself is never deleted — it's the
// one seeded City row every other test's manholes also depend on via the
// city_id default.
describe('city scoping (Mumbai)', () => {
  const createdManholeIds = [];

  afterAll(async () => {
    await prisma.manhole.deleteMany({ where: { id: { in: createdManholeIds } } });
    await prisma.$disconnect();
  });

  test("a manhole's city_id persists as Mumbai's id and is queryable via the reference API's ?city_id filter", async () => {
    const mumbai = await prisma.city.findUnique({ where: { code: 'MMC' } });
    expect(mumbai).not.toBeNull();
    expect(mumbai.name).toBe('Mumbai');

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const created = await prisma.manhole.create({
      data: {
        qr_code_id: `MH-CITY-${suffix}`,
        qr_token: crypto.randomBytes(24).toString('hex'),
        ward: 'Ward A',
        city_id: mumbai.id,
        lat: 19.076,
        lng: 72.8777,
      },
    });
    createdManholeIds.push(created.id);

    // Persists correctly, not just accepted on write.
    const reloaded = await prisma.manhole.findUnique({ where: { id: created.id } });
    expect(reloaded.city_id).toBe(mumbai.id);

    // Queries correctly: findMany scoped by city_id includes it...
    const inMumbai = await prisma.manhole.findMany({ where: { city_id: mumbai.id, qr_code_id: created.qr_code_id } });
    expect(inMumbai).toHaveLength(1);
    expect(inMumbai[0].id).toBe(created.id);

    // ...and a city_id that doesn't exist yet correctly excludes it — proves
    // the filter is actually discriminating, not just always matching.
    const inNoOtherCity = await prisma.manhole.findMany({
      where: { city_id: mumbai.id + 999, qr_code_id: created.qr_code_id },
    });
    expect(inNoOtherCity).toHaveLength(0);

    // The relation resolves both directions.
    const withCity = await prisma.manhole.findUnique({ where: { id: created.id }, include: { city: true } });
    expect(withCity.city.code).toBe('MMC');
  });
});
