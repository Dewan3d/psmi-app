'use client';

// ============================================================
// PSMI System — Phase 4: 1-Click PDF & Excel Scan Exporters
// ============================================================
// - Single-Shipment Dispatch / Return Slip (PDF via jspdf + autotable)
// - Single-Shipment Dispatch / Return Slip (Excel via exceljs)
// - Filtered Branch Scan Log Export (Multi-sheet Excel via exceljs)
// ============================================================

import type { ScanHistoryEntry } from '@/actions/shs/scan-history';

export function formatReasonLabel(reason: string): string {
  switch (reason) {
    case 'BRANCH_TRANSFER':
      return 'Transfer to Branch';
    case 'FAULTY_REPLACEMENT':
      return 'Customer Replacement';
    case 'FAULTY_DEFECT':
      return 'Faulty / Damaged Device';
    case 'REPOSSESSED':
      return 'Repossession / Recovery';
    case 'PENDING_CLAIM':
      return 'Branch Stock Claim';
    default:
      return reason || 'Transfer to Branch';
  }
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ── 1. SINGLE-SHIPMENT DISPATCH / RETURN SLIP (PDF) ────────────
export async function downloadShipmentSlipPdf(entry: ScanHistoryEntry) {
  const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  // Header band
  doc.setFillColor(15, 23, 42); // slate-900
  doc.rect(0, 0, pageWidth, 28, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text('PSMI — Branch Dispatch / Return Slip', 14, 13);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Ref: ${entry.trackingNumber}   •   Status: ${entry.status}`, 14, 21);

  doc.setFontSize(9);
  doc.text(
    `Generated: ${new Date().toLocaleString('en-GB', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })}`,
    pageWidth - 14,
    21,
    { align: 'right' }
  );

  // Metadata Table
  doc.setTextColor(15, 23, 42);
  const metaRows: Array<[string, string, string, string]> = [
    ['From Branch', entry.fromLocationName, 'To Destination', entry.toLocationName],
    ['Reason', formatReasonLabel(entry.reason), 'Status', entry.status],
    [
      'Dispatched / Logged By',
      entry.scrName,
      'Timestamp',
      new Date(entry.timestamp).toLocaleString('en-GB'),
    ],
    [
      'Received / Resolved By',
      entry.receivedByName || 'Pending',
      'Received At',
      entry.receivedAt ? new Date(entry.receivedAt).toLocaleString('en-GB') : 'Pending',
    ],
  ];

  if (entry.linkedOrderNo || entry.customerName) {
    metaRows.push([
      'Linked CRM Order #',
      entry.linkedOrderNo || '—',
      'Customer Name',
      entry.customerName || '—',
    ]);
  }
  if (entry.notes) {
    metaRows.push(['Notes', entry.notes, '', '']);
  }

  autoTable(doc, {
    startY: 34,
    head: [['Field', 'Details', 'Field', 'Details']],
    body: metaRows,
    theme: 'grid',
    headStyles: { fillColor: [241, 245, 249], textColor: [51, 65, 85], fontStyle: 'bold' },
    styles: { fontSize: 8.5, cellPadding: 2.5 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 34 },
      2: { fontStyle: 'bold', cellWidth: 34 },
    },
  });

  let currentY = (doc as any).lastAutoTable?.finalY ? (doc as any).lastAutoTable.finalY + 8 : 90;

  // Serialized Units Table
  if (entry.serials.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(`Serialized Units (${entry.serials.length})`, 14, currentY);

    autoTable(doc, {
      startY: currentY + 3,
      head: [['#', 'Serial Number']],
      body: entry.serials.map((sn, idx) => [String(idx + 1), sn]),
      theme: 'striped',
      headStyles: { fillColor: [79, 70, 229], textColor: [255, 255, 255] },
      styles: { fontSize: 9, font: 'courier', cellPadding: 2.5 },
      columnStyles: { 0: { cellWidth: 16, font: 'helvetica' } },
    });

    currentY = (doc as any).lastAutoTable?.finalY + 8;
  }

  // Accessories Table
  if (entry.accessories.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(`Accessories / Non-Serialized Items (${entry.accessories.length} SKUs)`, 14, currentY);

    autoTable(doc, {
      startY: currentY + 3,
      head: [['Accessory SKU', 'Sent Qty', 'Received Qty', 'Discrepancy']],
      body: entry.accessories.map((a) => [
        a.sku,
        String(a.sent_qty),
        a.received_qty === null ? 'Pending' : String(a.received_qty),
        a.discrepancy_qty === 0 ? 'None' : String(a.discrepancy_qty),
      ]),
      theme: 'striped',
      headStyles: { fillColor: [16, 185, 129], textColor: [255, 255, 255] },
      styles: { fontSize: 9, cellPadding: 2.5 },
    });

    currentY = (doc as any).lastAutoTable?.finalY + 10;
  }

  // Signature Footer
  const sigY = Math.min(Math.max(currentY + 6, 240), 270);
  doc.setDrawColor(203, 213, 225);
  doc.line(14, sigY, 68, sigY);
  doc.line(78, sigY, 132, sigY);
  doc.line(142, sigY, 196, sigY);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('Dispatched By (Signature & Date)', 14, sigY + 4.5);
  doc.text('Driver / Carrier (Signature & Date)', 78, sigY + 4.5);
  doc.text('Received By (Signature & Date)', 142, sigY + 4.5);

  doc.save(`PSMI_Slip_${entry.trackingNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf`);
}

// ── 2. SINGLE-SHIPMENT DISPATCH / RETURN SLIP (EXCEL) ──────────
export async function downloadShipmentSlipExcel(entry: ScanHistoryEntry) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'PSMI System';
  wb.created = new Date();

  const summary = wb.addWorksheet('Dispatch Slip');
  summary.columns = [
    { header: 'Field', key: 'field', width: 26 },
    { header: 'Value', key: 'value', width: 48 },
  ];

  summary.addRows([
    { field: 'Tracking / Reference', value: entry.trackingNumber },
    { field: 'Type', value: entry.entryType },
    { field: 'Status', value: entry.status },
    { field: 'From Branch', value: entry.fromLocationName },
    { field: 'To Destination', value: entry.toLocationName },
    { field: 'Reason', value: formatReasonLabel(entry.reason) },
    { field: 'Dispatched / Logged By', value: entry.scrName },
    { field: 'Timestamp', value: new Date(entry.timestamp).toLocaleString('en-GB') },
    { field: 'Received / Resolved By', value: entry.receivedByName || 'Pending' },
    {
      field: 'Received At',
      value: entry.receivedAt ? new Date(entry.receivedAt).toLocaleString('en-GB') : 'Pending',
    },
    { field: 'Linked CRM Order #', value: entry.linkedOrderNo || '' },
    { field: 'Customer Name', value: entry.customerName || '' },
    { field: 'Notes', value: entry.notes || '' },
  ]);

  summary.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  summary.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };

  if (entry.serials.length > 0) {
    const snSheet = wb.addWorksheet('Serialized Units');
    snSheet.columns = [
      { header: '#', key: 'num', width: 8 },
      { header: 'Serial Number', key: 'sn', width: 30 },
    ];
    entry.serials.forEach((sn, i) => snSheet.addRow({ num: i + 1, sn }));
    snSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    snSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };
  }

  if (entry.accessories.length > 0) {
    const accSheet = wb.addWorksheet('Accessories');
    accSheet.columns = [
      { header: 'Accessory SKU', key: 'sku', width: 32 },
      { header: 'Sent Qty', key: 'sent', width: 14 },
      { header: 'Received Qty', key: 'received', width: 16 },
      { header: 'Discrepancy', key: 'diff', width: 16 },
    ];
    entry.accessories.forEach((a) =>
      accSheet.addRow({
        sku: a.sku,
        sent: a.sent_qty,
        received: a.received_qty ?? 'Pending',
        diff: a.discrepancy_qty,
      })
    );
    accSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    accSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF059669' } };
  }

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  triggerBlobDownload(blob, `PSMI_Slip_${entry.trackingNumber.replace(/[^A-Za-z0-9_-]/g, '_')}.xlsx`);
}

// ── 3. FILTERED BRANCH SCAN LOG EXPORT (MULTI-SHEET EXCEL) ─────
export async function downloadFilteredScanLogExcel(entries: ScanHistoryEntry[]) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'PSMI System';
  wb.created = new Date();

  // Sheet 1: Summary Log
  const logSheet = wb.addWorksheet('Scan History Log');
  logSheet.columns = [
    { header: 'Tracking / Ref', key: 'ref', width: 22 },
    { header: 'Date / Time', key: 'date', width: 22 },
    { header: 'Type', key: 'type', width: 12 },
    { header: 'From Branch', key: 'from', width: 20 },
    { header: 'To Destination', key: 'to', width: 20 },
    { header: 'Reason', key: 'reason', width: 24 },
    { header: 'Status', key: 'status', width: 16 },
    { header: 'Staff / SCR', key: 'scr', width: 22 },
    { header: 'Received / Resolved By', key: 'recv', width: 22 },
    { header: 'Order #', key: 'order', width: 18 },
    { header: 'Customer', key: 'customer', width: 22 },
    { header: 'Serialized Units', key: 'snCount', width: 16 },
    { header: 'Accessory Lines', key: 'accCount', width: 16 },
    { header: 'Notes', key: 'notes', width: 34 },
  ];

  for (const e of entries) {
    logSheet.addRow({
      ref: e.trackingNumber,
      date: new Date(e.timestamp).toLocaleString('en-GB'),
      type: e.entryType,
      from: e.fromLocationName,
      to: e.toLocationName,
      reason: formatReasonLabel(e.reason),
      status: e.status,
      scr: e.scrName,
      recv: e.receivedByName || '',
      order: e.linkedOrderNo || '',
      customer: e.customerName || '',
      snCount: e.serials.length,
      accCount: e.accessories.length,
      notes: e.notes || '',
    });
  }
  logSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  logSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };

  // Sheet 2: Serialized Units Breakdown
  const snSheet = wb.addWorksheet('Serialized Units');
  snSheet.columns = [
    { header: 'Tracking / Ref', key: 'ref', width: 22 },
    { header: 'Date / Time', key: 'date', width: 22 },
    { header: 'Serial Number', key: 'sn', width: 28 },
    { header: 'From Branch', key: 'from', width: 20 },
    { header: 'To Destination', key: 'to', width: 20 },
    { header: 'Reason', key: 'reason', width: 24 },
    { header: 'Status', key: 'status', width: 16 },
    { header: 'Order #', key: 'order', width: 18 },
  ];
  for (const e of entries) {
    for (const sn of e.serials) {
      snSheet.addRow({
        ref: e.trackingNumber,
        date: new Date(e.timestamp).toLocaleString('en-GB'),
        sn,
        from: e.fromLocationName,
        to: e.toLocationName,
        reason: formatReasonLabel(e.reason),
        status: e.status,
        order: e.linkedOrderNo || '',
      });
    }
  }
  snSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  snSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F46E5' } };

  // Sheet 3: Accessories Breakdown
  const accSheet = wb.addWorksheet('Accessories');
  accSheet.columns = [
    { header: 'Tracking / Ref', key: 'ref', width: 22 },
    { header: 'Date / Time', key: 'date', width: 22 },
    { header: 'Accessory SKU', key: 'sku', width: 30 },
    { header: 'Sent Qty', key: 'sent', width: 12 },
    { header: 'Received Qty', key: 'recv', width: 14 },
    { header: 'Discrepancy', key: 'diff', width: 14 },
    { header: 'From Branch', key: 'from', width: 20 },
    { header: 'To Destination', key: 'to', width: 20 },
    { header: 'Status', key: 'status', width: 16 },
  ];
  for (const e of entries) {
    for (const a of e.accessories) {
      accSheet.addRow({
        ref: e.trackingNumber,
        date: new Date(e.timestamp).toLocaleString('en-GB'),
        sku: a.sku,
        sent: a.sent_qty,
        recv: a.received_qty ?? 'Pending',
        diff: a.discrepancy_qty,
        from: e.fromLocationName,
        to: e.toLocationName,
        status: e.status,
      });
    }
  }
  accSheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  accSheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF059669' } };

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const stamp = new Date().toISOString().slice(0, 10);
  triggerBlobDownload(blob, `PSMI_Branch_Scan_Log_${stamp}.xlsx`);
}
