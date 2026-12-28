import type { ConsumptionChemicalDto, ConsumptionImportRowDto } from './dto/chemical-consumption.dto';
import { historyKey } from './consumption-history';
import { addressKey, type ConsumptionProperty } from './consumption-property-matching';
import { productKey, unitKey } from './consumption-products';

type Match<T> = { row: ConsumptionImportRowDto; matches: T[] };

function sumChemicals(rows: ConsumptionImportRowDto[]) {
  const chemicals = new Map<string, ConsumptionChemicalDto>();
  for (const row of rows) for (const item of row.chemicals ?? []) {
    const key = `${productKey(item.name)}|${unitKey(item.unit)}`;
    const total = chemicals.get(key) ?? { name: item.name, unit: item.unit, quantity: 0, cost: 0 };
    total.quantity += item.quantity;
    total.cost = Math.round((total.cost + item.cost) * 100) / 100;
    for (const usage of item.technicians ?? []) {
      const technicians = total.technicians ??= [];
      const existing = technicians.find((entry) => entry.name.trim().toLowerCase() === usage.name.trim().toLowerCase());
      if (existing) {
        existing.quantity += usage.quantity;
        existing.cost = Math.round((existing.cost + usage.cost) * 100) / 100;
        if (usage.serviceDates?.length) {
          existing.serviceDates = [...new Set([...(existing.serviceDates ?? []), ...usage.serviceDates])].sort();
        }
      } else technicians.push({ ...usage });
    }
    chemicals.set(key, total);
  }
  return [...chemicals.values()];
}

export function consolidateSkimmerLocations<T extends ConsumptionProperty>(
  entries: Match<T>[],
  properties: T[],
): Match<T>[] {
  const byTitle = new Map<string, Match<T>[]>();
  for (const entry of entries) {
    const title = historyKey(entry.row.propertyName);
    if (title) byTitle.set(title, [...(byTitle.get(title) ?? []), entry]);
  }

  const consolidated = new Map<Match<T>, Match<T>>();
  const combinedRows = new Set<Match<T>>();
  for (const [title, group] of byTitle) {
    if (group.length < 2 || group.some(({ row, matches }) =>
      !row.addressLine1?.trim() || !row.chemicals?.length ||
      row.monthlyFee !== undefined || row.propertyId || matches.length > 1,
    )) continue;

    const matched = group.flatMap((entry) => entry.matches);
    if (new Set(matched.map((property) => property.id)).size > 1) continue;
    const named = properties.filter((property) => historyKey(property.name) === title);
    // An unresolved location needs a single Home record with the same title.
    const target = matched.length === group.length ? matched[0] : named.length === 1 ? named[0] : undefined;
    if (!target || matched.some((property) => property.id !== target.id)) continue;

    const addresses = group.map(({ row }) => addressKey(row.addressLine1!, target));
    if (addresses.some((address) => !address) || new Set(addresses).size !== group.length) continue;

    const rows = group.map((entry) => entry.row);
    consolidated.set(group[0], {
      row: {
        propertyName: rows[0].propertyName,
        propertyId: target.id,
        addressLine1: target.addressLine1 ?? undefined,
        chemicals: sumChemicals(rows),
      },
      matches: [target],
    });
    for (const entry of group.slice(1)) combinedRows.add(entry);
  }
  return entries.filter((entry) => !combinedRows.has(entry)).map((entry) => consolidated.get(entry) ?? entry);
}
