import React, { useEffect, useMemo, useRef, useState } from "react";
import { PauseCircle, Plus, Printer, Trash2, CheckCircle2, AlertTriangle } from "lucide-react";
import { posDb, requestPersistentStorage, type CartLine, type ParkedBill, type PosItem } from "../db/posDb";
import { buildEscPosReceipt } from "../utils/escpos";

const POUCH_RUSH = [
    { code: "MSD", label: "Masoor", priceKg: 112 },
    { code: "MGD", label: "Moong", priceKg: 138 },
    { code: "CND", label: "Chana", priceKg: 96 },
    { code: "RCB1", label: "Poha", priceKg: 64 },
    { code: "BSN", label: "Besan", priceKg: 105 },
    { code: "MYD", label: "Maida", priceKg: 52 },
];

function parseStickerOrCode(raw: string): { baseCode: string; slabPrice?: number; grams?: number; warning?: string } {
    const clean = raw.trim().toUpperCase().replace(/[\s-]/g, "");
    if (!clean) return { baseCode: "" };

    // Match e.g. KLM581080G or MSD65250G or KLM581KG
    const m = clean.match(/^([A-Z]+)(\d+)?(?:(\d+(?:\.\d+)?)(KG|G|ML|L|PCS))?$/);
    if (!m) {
        return { baseCode: clean, warning: "Unclear sticker format — use manual picker" };
    }
    const baseCode = m[1];
    const slabPrice = m[2] ? Number(m[2]) : undefined;
    const qty = m[3] ? Number(m[3]) : undefined;
    const unit = m[4];

    let grams: number | undefined;
    if (qty !== undefined && unit) {
        if (unit === "KG" || unit === "L") grams = Math.round(qty * 1000);
        else if (unit === "G" || unit === "ML") grams = Math.round(qty);
        else grams = qty;
    }
    return { baseCode, slabPrice, grams };
}

export default function BillingCounterPage() {
    const inputRef = useRef<HTMLInputElement | null>(null);

    const [codeInput, setCodeInput] = useState("");
    const [lines, setLines] = useState<CartLine[]>([]);
    const [parked, setParked] = useState<ParkedBill[]>([]);
    const [toast, setToast] = useState<string | null>(null);

    // Manual ad-hoc item sheet
    const [showManual, setShowManual] = useState(false);
    const [manualName, setManualName] = useState("");
    const [manualPrice, setManualPrice] = useState("");

    // Checkout drawer
    const [checkoutOpen, setCheckoutOpen] = useState(false);
    const [cashTender, setCashTender] = useState<string>("");
    const [upiAmount, setUpiAmount] = useState<string>("0");
    const [upiVerified, setUpiVerified] = useState(false);
    const [counterAOnline] = useState(true);
    const [lastReceiptBytes, setLastReceiptBytes] = useState<Uint8Array | null>(null);

    useEffect(() => {
        void requestPersistentStorage();
        void loadParked();
        inputRef.current?.focus();
    }, []);

    useEffect(() => {
        if (!toast) return;
        const t = setTimeout(() => setToast(null), 2000);
        return () => clearTimeout(t);
    }, [toast]);

    async function loadParked() {
        setParked(await posDb.parked.orderBy("parkedAt").reverse().toArray());
    }

    function refocusInput() {
        requestAnimationFrame(() => inputRef.current?.focus());
    }

    function addOrBumpItem(item: PosItem, qty = 1, displayQty = `${qty}`, lineTotal?: number) {
        const now = Date.now();
        setLines((prev) => {
            const idx = prev.findIndex(
                (l) => l.item.id === item.id && !item.isManual && now - (l.lastScannedAt ?? 0) < 2000
            );
            if (idx >= 0) {
                const copy = [...prev];
                const nextQty = copy[idx].qty + qty;
                const nextTotal =
                    lineTotal !== undefined
                        ? copy[idx].lineTotal + lineTotal
                        : Number((nextQty * item.storePrice).toFixed(2));
                copy[idx] = {
                    ...copy[idx],
                    qty: nextQty,
                    displayQty: item.unitType === "PCS" ? `${nextQty}` : `${nextQty}${item.unitType}`,
                    lineTotal: nextTotal,
                    lastScannedAt: now,
                };
                setToast(`+1 · now ×${nextQty}`);
                return copy;
            }
            const computedTotal = lineTotal !== undefined ? lineTotal : Number((qty * item.storePrice).toFixed(2));
            return [
                ...prev,
                {
                    lineId: `${now}-${Math.random().toString(36).slice(2, 7)}`,
                    item,
                    qty,
                    displayQty,
                    lineTotal: computedTotal,
                    lastScannedAt: now,
                },
            ];
        });
        refocusInput();
    }

    function handleCodeSubmit(e: React.FormEvent) {
        e.preventDefault();
        const parsed = parseStickerOrCode(codeInput);
        if (!parsed.baseCode) return;

        if (parsed.warning) {
            setToast(parsed.warning);
            setCodeInput("");
            refocusInput();
            return;
        }

        const slabRate = parsed.slabPrice ?? 60;
        const grams = parsed.grams ?? 1000;
        const total = Number(((grams / 1000) * slabRate).toFixed(2));

        addOrBumpItem(
            {
                id: `slab-${parsed.baseCode}-${slabRate}`,
                name: `${parsed.baseCode} @ ₹${slabRate}/kg`,
                baseCode: parsed.baseCode,
                slabPrice: slabRate,
                unitType: "G",
                storePrice: slabRate / 1000,
            },
            grams,
            `${grams}G`,
            total
        );
        setCodeInput("");
    }

    function addManualItem(e: React.FormEvent) {
        e.preventDefault();
        const price = Number(manualPrice);
        if (!manualName.trim() || !price || price <= 0) return;
        addOrBumpItem(
            {
                id: `manual-${Date.now()}`,
                name: manualName.trim(),
                unitType: "PCS",
                storePrice: price,
                isManual: true,
            },
            1,
            "1",
            price
        );
        setManualName("");
        setManualPrice("");
        setShowManual(false);
    }

    async function parkCurrentCart() {
        if (lines.length === 0) return;
        const record: ParkedBill = {
            id: `park-${Date.now()}`,
            label: `Cart ${parked.length + 1}`,
            lines,
            parkedAt: new Date().toISOString(),
        };
        await posDb.parked.put(record);
        setLines([]);
        await loadParked();
        setToast(`Parked ${record.label}`);
        refocusInput();
    }

    async function resumeCart(p: ParkedBill) {
        if (lines.length > 0) await parkCurrentCart();
        setLines(p.lines);
        await posDb.parked.delete(p.id);
        await loadParked();
        refocusInput();
    }

    const grandTotal = useMemo(
        () => Number(lines.reduce((s, l) => s + l.lineTotal, 0).toFixed(2)),
        [lines]
    );

    const upiVal = Math.max(0, Number(upiAmount) || 0);
    const cashNeeded = Math.max(0, Number((grandTotal - upiVal).toFixed(2)));
    const cashReceived = Number(cashTender) || cashNeeded;
    const changeDue = Math.max(0, Number((cashReceived - cashNeeded).toFixed(2)));

    async function completeBill(printMode: "DIRECT" | "RELAY_COUNTER_A" | "PDF_FALLBACK") {
        const billNumber = `B-${Date.now().toString().slice(-6)}`;
        const receipt = buildEscPosReceipt({
            storeName: "KIRANA SUPERMARKET",
            counterName: "Counter B",
            billNumber,
            items: lines.map((l) => ({ name: l.item.name, qtyLabel: l.displayQty, total: l.lineTotal })),
            mrpSavings: 0,
            grandTotal,
            cashPaid: cashNeeded,
            upiPaid: upiVal,
            upiVerified,
            changeDue,
        });
        setLastReceiptBytes(receipt);

        const idemKey = `bill-${billNumber}-${crypto.randomUUID()}`;
        await posDb.outbox.add({
            type: "BILL_CREATE",
            idempotencyKey: idemKey,
            payload: {
                bill_number: billNumber,
                grand_total: grandTotal,
                cash_paid: cashNeeded,
                upi_paid: upiVal,
                upi_verified: upiVerified,
                print_mode: printMode,
                lines: lines.map((l) => ({
                    name: l.item.name,
                    qty: l.qty,
                    unit: l.item.unitType,
                    line_total: l.lineTotal,
                })),
            },
            createdAt: new Date().toISOString(),
        });

        if (printMode === "PDF_FALLBACK") {
            window.print();
        }

        setLines([]);
        setCashTender("");
        setUpiAmount("0");
        setUpiVerified(false);
        setCheckoutOpen(false);
        setToast(
            printMode === "RELAY_COUNTER_A"
                ? `Bill ${billNumber} queued for Counter A thermal print`
                : `Bill ${billNumber} saved`
        );
        refocusInput();
    }

    return (
        <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
            {/* Slim Rush-Hour Top Bar */}
            <header className="sticky top-0 z-20 bg-white border-b px-3 py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <span className="font-black text-teal-800 text-base">COUNTER</span>
                    <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-full ${counterAOnline ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                            }`}
                    >
                        {counterAOnline ? "Counter A: Thermal Ready" : "Counter A: Offline"}
                    </span>
                </div>

                <div className="flex items-center gap-2">
                    {parked.length > 0 && (
                        <button
                            type="button"
                            onClick={() => void resumeCart(parked[0])}
                            className="px-2.5 py-1.5 rounded-xl bg-amber-500 text-white text-xs font-extrabold"
                        >
                            Held ({parked.length})
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => void parkCurrentCart()}
                        disabled={lines.length === 0}
                        className="p-2 rounded-xl bg-slate-100 disabled:opacity-40"
                        title="Hold Bill"
                    >
                        <PauseCircle size={18} />
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowManual(true)}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-bold flex items-center gap-1"
                    >
                        <Plus size={15} /> Manual
                    </button>
                </div>
            </header>

            {toast && (
                <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 bg-slate-900 text-white text-sm font-bold px-4 py-2 rounded-full shadow-lg flex items-center gap-2">
                    <CheckCircle2 size={16} className="text-emerald-400" />
                    {toast}
                </div>
            )}

            {/* Primary Scan / Sticker Input */}
            <form onSubmit={handleCodeSubmit} className="p-3 bg-white border-b flex gap-2">
                <input
                    ref={inputRef}
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value)}
                    placeholder="Scan barcode or type KLM58-1080G..."
                    inputMode="search"
                    autoFocus
                    className="flex-1 px-4 py-3 rounded-xl border-2 border-teal-700 text-base font-bold outline-none"
                />
                <button
                    type="submit"
                    className="px-5 py-3 rounded-xl bg-teal-700 text-white font-extrabold text-sm"
                >
                    ADD
                </button>
            </form>

            {/* 2-Tap Pouch Rush Strip */}
            <div className="px-3 py-2 grid grid-cols-6 gap-1.5">
                {POUCH_RUSH.map((p) => (
                    <button
                        key={p.code}
                        type="button"
                        onClick={() =>
                            addOrBumpItem(
                                {
                                    id: `pouch-${p.code}`,
                                    name: `${p.code} ${p.label} 1KG`,
                                    baseCode: p.code,
                                    slabPrice: p.priceKg,
                                    unitType: "KG",
                                    storePrice: p.priceKg,
                                },
                                1,
                                "1KG",
                                p.priceKg
                            )
                        }
                        className="py-2 rounded-xl bg-orange-50 border border-orange-200 text-center active:scale-95"
                    >
                        <div className="text-xs font-black text-orange-900">{p.code}</div>
                        <div className="text-[11px] font-bold text-orange-700">₹{p.priceKg}</div>
                    </button>
                ))}
            </div>

            {/* Active Cart Lines */}
            <main className="flex-1 px-3 py-2 space-y-2 overflow-y-auto pb-28">
                {lines.length === 0 ? (
                    <div className="text-center text-slate-400 text-sm py-12 font-medium">
                        Scan item or enter sticker code to start bill
                    </div>
                ) : (
                    lines.map((l) => (
                        <div
                            key={l.lineId}
                            className="bg-white rounded-xl border p-3 flex items-center justify-between gap-2"
                        >
                            <div>
                                <div className="font-bold text-sm">{l.item.name}</div>
                                <div className="text-xs text-slate-500">Qty: {l.displayQty}</div>
                            </div>
                            <div className="flex items-center gap-3">
                                <div className="font-black text-base text-teal-800">₹{l.lineTotal.toFixed(2)}</div>
                                <button
                                    type="button"
                                    onClick={() => setLines((prev) => prev.filter((x) => x.lineId !== l.lineId))}
                                    className="p-1.5 text-red-600 bg-red-50 rounded-lg"
                                >
                                    <Trash2 size={16} />
                                </button>
                            </div>
                        </div>
                    ))
                )}
            </main>

            {/* Bottom Checkout Bar */}
            <footer className="fixed bottom-0 inset-x-0 bg-white border-t p-3 flex items-center justify-between gap-3">
                <div>
                    <div className="text-[11px] font-bold text-slate-500 uppercase">Total</div>
                    <div className="text-2xl font-black text-slate-900">₹{grandTotal.toFixed(2)}</div>
                </div>
                <button
                    type="button"
                    disabled={lines.length === 0}
                    onClick={() => {
                        setCashTender(String(grandTotal));
                        setCheckoutOpen(true);
                    }}
                    className="px-7 py-3.5 rounded-2xl bg-emerald-700 disabled:opacity-40 text-white font-black text-base"
                >
                    PAY & PRINT
                </button>
            </footer>

            {/* Manual Item Drawer */}
            {showManual && (
                <div className="fixed inset-0 z-50 bg-black/60 flex items-end">
                    <form onSubmit={addManualItem} className="w-full bg-white rounded-t-3xl p-4 space-y-3">
                        <div className="font-black text-base">Manual Item (Cost Pending)</div>
                        <input
                            value={manualName}
                            onChange={(e) => setManualName(e.target.value)}
                            placeholder="Item name"
                            className="w-full px-3 py-2.5 rounded-xl border font-semibold"
                            required
                        />
                        <input
                            type="number"
                            step="0.01"
                            value={manualPrice}
                            onChange={(e) => setManualPrice(e.target.value)}
                            placeholder="Price ₹"
                            className="w-full px-3 py-2.5 rounded-xl border-2 border-teal-700 font-bold"
                            required
                        />
                        <div className="grid grid-cols-2 gap-2">
                            <button
                                type="button"
                                onClick={() => setShowManual(false)}
                                className="py-3 rounded-xl bg-slate-100 font-bold"
                            >
                                Cancel
                            </button>
                            <button type="submit" className="py-3 rounded-xl bg-teal-700 text-white font-bold">
                                Add to Bill
                            </button>
                        </div>
                    </form>
                </div>
            )}

            {/* Checkout Drawer */}
            {checkoutOpen && (
                <div className="fixed inset-0 z-50 bg-black/60 flex items-end">
                    <div className="w-full bg-white rounded-t-3xl p-4 space-y-3">
                        <div className="flex justify-between items-center">
                            <span className="font-black text-lg">Checkout · ₹{grandTotal.toFixed(2)}</span>
                            <button
                                type="button"
                                onClick={() => setCheckoutOpen(false)}
                                className="text-sm font-bold text-slate-500"
                            >
                                Close
                            </button>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                            <div>
                                <label className="text-xs font-bold text-slate-500">UPI Amount ₹</label>
                                <input
                                    type="number"
                                    value={upiAmount}
                                    onChange={(e) => setUpiAmount(e.target.value)}
                                    className="w-full px-3 py-2 rounded-xl border font-bold"
                                />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-slate-500">Cash Tendered ₹</label>
                                <input
                                    type="number"
                                    value={cashTender}
                                    onChange={(e) => setCashTender(e.target.value)}
                                    className="w-full px-3 py-2 rounded-xl border font-bold"
                                />
                            </div>
                        </div>

                        {/* Quick Cash Chips */}
                        <div className="flex gap-1.5 flex-wrap">
                            {[cashNeeded, 100, 200, 500, 2000].map((v, i) => (
                                <button
                                    key={`${v}-${i}`}
                                    type="button"
                                    onClick={() => setCashTender(String(v))}
                                    className="px-3 py-1.5 rounded-lg bg-slate-100 text-xs font-extrabold"
                                >
                                    {i === 0 ? `Exact ₹${v}` : `₹${v}`}
                                </button>
                            ))}
                        </div>

                        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex justify-between items-center">
                            <span className="text-xs font-extrabold text-emerald-900">Return Change</span>
                            <span className="text-xl font-black text-emerald-900">₹{changeDue.toFixed(2)}</span>
                        </div>

                        {upiVal > 0 && (
                            <label className="flex items-center gap-2 p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900">
                                <input
                                    type="checkbox"
                                    checked={upiVerified}
                                    onChange={(e) => setUpiVerified(e.target.checked)}
                                />
                                <AlertTriangle size={15} />
                                UPI Verified on Soundbox (leave unchecked to flag as UNVERIFIED)
                            </label>
                        )}

                        <div className="grid grid-cols-3 gap-2 pt-1">
                            <button
                                type="button"
                                onClick={() => void completeBill("DIRECT")}
                                className="py-3 rounded-xl bg-slate-900 text-white font-extrabold text-xs flex items-center justify-center gap-1"
                            >
                                <Printer size={15} /> Print Here
                            </button>
                            <button
                                type="button"
                                onClick={() => void completeBill("RELAY_COUNTER_A")}
                                className="py-3 rounded-xl bg-teal-700 text-white font-extrabold text-xs"
                            >
                                Counter A Print
                            </button>
                            <button
                                type="button"
                                onClick={() => void completeBill("PDF_FALLBACK")}
                                className="py-3 rounded-xl bg-slate-100 text-slate-800 font-extrabold text-xs"
                            >
                                Browser PDF
                            </button>
                        </div>
                        {lastReceiptBytes && (
                            <div className="text-[11px] text-slate-400 text-center">
                                ESC/POS buffer ready ({lastReceiptBytes.byteLength} bytes)
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}