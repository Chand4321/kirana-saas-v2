import Dexie, { type Table } from "dexie";

export interface PosItem {
    id: string;
    name: string;
    barcode?: string;
    baseCode?: string;
    slabPrice?: number;
    unitType: "PCS" | "KG" | "G" | "L" | "ML";
    storePrice: number;
    mrp?: number;
    isManual?: boolean;
}

export interface CartLine {
    lineId: string;
    item: PosItem;
    qty: number; // grams/ml if loose, units if PCS
    displayQty: string; // e.g. "1080G", "250G", "2"
    lineTotal: number;
    lastScannedAt?: number;
}

export interface ParkedBill {
    id: string;
    label: string;
    lines: CartLine[];
    parkedAt: string;
}

export interface OutboxRecord {
    id?: number;
    type: "BILL_CREATE" | "PRINT_REQUEST";
    idempotencyKey: string;
    payload: Record<string, unknown>;
    createdAt: string;
}

class KiranaPosDB extends Dexie {
    catalog!: Table<PosItem, string>;
    parked!: Table<ParkedBill, string>;
    outbox!: Table<OutboxRecord, number>;

    constructor() {
        super("KiranaPosFreshDB");
        this.version(1).stores({
            catalog: "id, barcode, baseCode, name",
            parked: "id, parkedAt",
            outbox: "++id, type, idempotencyKey, createdAt",
        });
    }
}

export const posDb = new KiranaPosDB();

export async function requestPersistentStorage(): Promise<boolean> {
    if (navigator.storage && navigator.storage.persist) {
        try {
            return await navigator.storage.persist();
        } catch {
            return false;
        }
    }
    return false;
}