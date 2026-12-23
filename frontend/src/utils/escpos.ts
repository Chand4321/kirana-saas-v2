export interface ReceiptInput {
    storeName: string;
    counterName: string;
    billNumber: string;
    isDuplicate?: boolean;
    reprintCount?: number;
    items: { name: string; qtyLabel: string; total: number }[];
    mrpSavings: number;
    grandTotal: number;
    cashPaid: number;
    upiPaid: number;
    upiVerified: boolean;
    changeDue: number;
}

export function buildEscPosReceipt(r: ReceiptInput): Uint8Array {
    const enc = new TextEncoder();
    const lines: string[] = [];
    const ESC = "\x1b";
    const GS = "\x1d";

    lines.push(`${ESC}@`); // Init
    lines.push(`${ESC}a\x01`); // Center
    lines.push(`${GS}!\x11${r.storeName}\n${GS}!\x00`);
    lines.push(`${r.counterName} | Bill #${r.billNumber}\n`);
    if (r.isDuplicate) {
        lines.push(`*** DUPLICATE (#${r.reprintCount ?? 1}) ***\n`);
    }
    lines.push("--------------------------------\n");
    lines.push(`${ESC}a\x00`); // Left

    for (const it of r.items) {
        lines.push(`${it.name.slice(0, 32)}\n`);
        lines.push(`  ${it.qtyLabel.padEnd(14)} Rs.${it.total.toFixed(2)}\n`);
    }

    lines.push("--------------------------------\n");
    if (r.mrpSavings > 0) {
        lines.push(`You Saved: Rs.${r.mrpSavings.toFixed(2)}\n`);
    }
    lines.push(`${GS}!\x01TOTAL: Rs.${r.grandTotal.toFixed(2)}\n${GS}!\x00`);
    if (r.cashPaid > 0) lines.push(`Cash: Rs.${r.cashPaid.toFixed(2)}\n`);
    if (r.upiPaid > 0) {
        lines.push(`UPI: Rs.${r.upiPaid.toFixed(2)} [${r.upiVerified ? "VERIFIED" : "UNVERIFIED"}]\n`);
    }
    if (r.changeDue > 0) lines.push(`Change: Rs.${r.changeDue.toFixed(2)}\n`);
    lines.push("\n\n");

    return enc.encode(lines.join(""));
}