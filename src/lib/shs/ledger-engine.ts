import fs from 'fs';
import path from 'path';
import * as XLSX from 'xlsx';
import { parseProductDetailCombo } from './combo-parser';

export interface LedgerTransaction {
  type: 'TRANSFER' | 'SALE';
  timestamp: string; // ISO format
  allotNo?: string;
  orderNo?: string;
  sender?: string;
  receiver?: string; // or selling DSA
  branch?: string;
  sn?: string;
  sku?: string;
  quantity: number;
  isAccessory: boolean;
}

export interface BranchCustodialState {
  branch: string;
  // Net physical stock totals
  serializedUnits: number;
  accessoriesCount: number;
  // Detailed holdings by custodian
  custodians: Record<
    string,
    {
      role: 'SCR' | 'TSE' | 'DSA' | 'UNKNOWN';
      serializedSns: Set<string>;
      accessories: Record<string, number>;
    }
  >;
  salesCount: number;
}

const CUTOFF_DATE_STR = '2026-09-29T00:00:00.000Z';

export class DoubleEntryLedgerEngine {
  private staffBranchMap: Map<string, { branch: string; role: 'SCR' | 'TSE' | 'DSA' | 'UNKNOWN' }> = new Map();
  private branchStates: Map<string, BranchCustodialState> = new Map();
  private baselineState: Map<string, { serialized: number; accessories: number }> = new Map();
  private snHolders: Map<string, { currentCustodian: string; branch: string }> = new Map();

  constructor() {}

  // 1. Initialize Staff & Roster
  public setStaffRoster(staffList: Array<{ staff_name: string; branch: string; role: any }>) {
    for (const s of staffList) {
      const name = s.staff_name.toLowerCase().trim();
      let role: 'SCR' | 'TSE' | 'DSA' | 'UNKNOWN' = 'DSA';
      const r = String(s.role || '').toUpperCase();
      if (r.includes('SCR')) role = 'SCR';
      else if (r.includes('TSE')) role = 'TSE';
      else if (r.includes('DSA')) role = 'DSA';

      this.staffBranchMap.set(name, { branch: s.branch.trim(), role });
    }
  }

  private getOrCreateBranch(branchName: string): BranchCustodialState {
    const b = branchName || 'Unassigned';
    if (!this.branchStates.has(b)) {
      this.branchStates.set(b, {
        branch: b,
        serializedUnits: 0,
        accessoriesCount: 0,
        custodians: {},
        salesCount: 0,
      });
    }
    return this.branchStates.get(b)!;
  }

  // 2. Process Transfer Debit / Credit
  public recordTransfer(item: {
    allotNo: string;
    timestamp: string;
    sender: string;
    receiver: string;
    sn?: string;
    sku: string;
    quantity: number;
    isSerialized: boolean;
  }) {
    const senderName = (item.sender || '').trim();
    const receiverName = (item.receiver || '').trim();
    const qty = item.quantity || 1;

    const receiverInfo = this.staffBranchMap.get(receiverName.toLowerCase()) || {
      branch: receiverName.toLowerCase().includes('lagos') ? 'Lagos HQ' : 'General / Field Custody',
      role: 'UNKNOWN',
    };

    const senderInfo = this.staffBranchMap.get(senderName.toLowerCase()) || {
      branch: senderName.toLowerCase().includes('lagos') ? 'Lagos HQ' : 'General / Field Custody',
      role: 'UNKNOWN',
    };

    const toBranchState = this.getOrCreateBranch(receiverInfo.branch);

    // If sender is a recognized branch and not HQ, deduct from sender
    if (senderInfo.branch !== 'Lagos HQ' && this.branchStates.has(senderInfo.branch)) {
      const fromBranchState = this.branchStates.get(senderInfo.branch)!;
      if (item.isSerialized) {
        fromBranchState.serializedUnits = Math.max(0, fromBranchState.serializedUnits - qty);
      } else {
        fromBranchState.accessoriesCount = Math.max(0, fromBranchState.accessoriesCount - qty);
      }

      // Deduct from sender custodian
      if (fromBranchState.custodians[senderName]) {
        if (item.sn) fromBranchState.custodians[senderName].serializedSns.delete(item.sn);
        if (!item.isSerialized) {
          const cur = fromBranchState.custodians[senderName].accessories[item.sku] || 0;
          fromBranchState.custodians[senderName].accessories[item.sku] = Math.max(0, cur - qty);
        }
      }
    }

    // Add to receiver branch
    if (receiverInfo.branch !== 'Lagos HQ') {
      if (item.isSerialized) {
        toBranchState.serializedUnits += qty;
      } else {
        toBranchState.accessoriesCount += qty;
      }

      // Add to receiver custodian
      if (!toBranchState.custodians[receiverName]) {
        toBranchState.custodians[receiverName] = {
          role: receiverInfo.role,
          serializedSns: new Set(),
          accessories: {},
        };
      }

      if (item.sn) {
        toBranchState.custodians[receiverName].serializedSns.add(item.sn);
        this.snHolders.set(item.sn, {
          currentCustodian: receiverName,
          branch: receiverInfo.branch,
        });
      }

      if (!item.isSerialized) {
        const cur = toBranchState.custodians[receiverName].accessories[item.sku] || 0;
        toBranchState.custodians[receiverName].accessories[item.sku] = cur + qty;
      }
    }
  }

  // 3. Process Verified Combo Sale
  public recordSale(sale: {
    orderNo: string;
    timestamp: string;
    dsaName: string;
    branch: string;
    sn?: string;
    productDetail: string;
    isPaid: boolean;
  }) {
    if (!sale.isPaid) {
      // Unpaid or pending down payment remains in DSA custody
      return;
    }

    const dsaName = (sale.dsaName || '').trim();
    const branchName = sale.branch || this.staffBranchMap.get(dsaName.toLowerCase())?.branch || 'General / Field Custody';
    const branchState = this.getOrCreateBranch(branchName);

    branchState.salesCount += 1;

    // Decompose combo
    const combo = parseProductDetailCombo(sale.productDetail, sale.sn);

    for (const part of combo) {
      if (part.isPrimaryDevice && sale.sn) {
        branchState.serializedUnits = Math.max(0, branchState.serializedUnits - 1);
        if (branchState.custodians[dsaName]) {
          branchState.custodians[dsaName].serializedSns.delete(sale.sn);
        }
        this.snHolders.delete(sale.sn);
      } else {
        // Deduct accessory / panel
        branchState.accessoriesCount = Math.max(0, branchState.accessoriesCount - part.quantity);
        if (branchState.custodians[dsaName]) {
          const cur = branchState.custodians[dsaName].accessories[part.sku] || 0;
          branchState.custodians[dsaName].accessories[part.sku] = Math.max(0, cur - part.quantity);
        }
      }
    }
  }

  // 4. Freeze Baseline at Cutoff (28/09/2026 23:59:59)
  public freezeBaseline() {
    this.baselineState.clear();
    for (const [branch, state] of this.branchStates.entries()) {
      this.baselineState.set(branch, {
        serialized: state.serializedUnits,
        accessories: state.accessoriesCount,
      });
    }
  }

  // 5. Get Live Reconciled Summary
  public getSummaries() {
    return Array.from(this.branchStates.values()).map((state) => {
      const base = this.baselineState.get(state.branch) || { serialized: 0, accessories: 0 };
      return {
        branch: state.branch,
        baselineUnits: base.serialized,
        baselineAccessories: base.accessories,
        currentUnits: state.serializedUnits,
        currentAccessories: state.accessoriesCount,
        salesCount: state.salesCount,
      };
    });
  }
}

