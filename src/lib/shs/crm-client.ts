// ============================================================
// Bluetti CRM API Client (Native Next.js fetch — Vercel-Safe)
// ============================================================

import crypto from 'crypto';

const CRM_APP_KEY = '17C10D66B85BCB6F56D587FAA5B';
const SSO_AUTH_URL =
  `https://ssopry.bluettipower.com/auth?app=${CRM_APP_KEY}&redirect=https%3A%2F%2Fmgt.bluettipower.com%2F%23%2Flogin`;
const SSO_TOKEN_URL = 'https://ssopry.bluettipower.com/token';

const CRM_BASE = 'https://gwpry.bluettipower.com/api/blugohire';
const DETAIL_API_ENDPOINT = `${CRM_BASE}/repertory/allot/detail`;
const ALLOT_PAGE_ENDPOINT = `${CRM_BASE}/repertory/allot/page`;
const SALES_PAGE_ENDPOINT = `${CRM_BASE}/order/page`;
const AFTERSALES_PAGE_ENDPOINT = `${CRM_BASE}/afterSalesManage/page`;
const STAFF_PAGE_ENDPOINT = `${CRM_BASE}/userCustomer/page`;
const REPERTORY_MANAGER_PAGE_ENDPOINT = `${CRM_BASE}/site/repertory/manager/getPage`;
const MINE_REPERTORY_PAGE_ENDPOINT = `${CRM_BASE}/userCustomer/getMineRepertoryPage`;
const CUSTOMER_PARTS_PAGE_ENDPOINT = `${CRM_BASE}/userCustomer/partsPage`;

/**
 * Pure-HTTP 2-step Bluetti SSO login (Vercel-safe, zero browser/Playwright).
 * 1. POST ssopry.bluettipower.com/auth with SHA-256(password) -> 302 Location (jwtalias & jwtmask)
 * 2. GET  ssopry.bluettipower.com/token with jwtalias & jwtmask headers -> fresh Bearer token
 */
export async function loginToBluettiCrm(email: string, password: string): Promise<string> {
  const cleanEmail = email.trim();
  const cleanPwd = password.trim();
  if (!cleanEmail || !cleanPwd) {
    throw new CrmAuthError('CRM_EMAIL and CRM_PASSWORD must be configured for automatic login.');
  }

  const encryptedpwd = crypto
    .createHash('sha256')
    .update(cleanPwd, 'utf8')
    .digest('hex')
    .toUpperCase();

  const formBody = new URLSearchParams({
    authType: 'ACCOUNT',
    encryptedpwd,
    phoneCountry: '',
    username: cleanEmail,
    accountpwd: cleanPwd,
  });

  const authRes = await fetch(SSO_AUTH_URL, {
    method: 'POST',
    redirect: 'manual',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://ssopry.bluettipower.com',
      referer: SSO_AUTH_URL,
      'user-agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    },
    body: formBody.toString(),
  });

  const location = authRes.headers.get('location') || '';
  const aliasMatch = location.match(/jwtalias=([^&]+)/);
  const maskMatch = location.match(/jwtmask=([^&]+)/);
  if (!aliasMatch || !maskMatch) {
    throw new CrmAuthError(
      `Bluetti SSO login failed (HTTP ${authRes.status}): verify CRM_EMAIL and CRM_PASSWORD.`
    );
  }

  const jwtalias = aliasMatch[1];
  const jwtmask = maskMatch[1];

  // Collect JSESSIONID cookie if returned
  const rawSetCookie = authRes.headers.get('set-cookie') || '';
  const jsessionMatch = rawSetCookie.match(/JSESSIONID=[^;]+/);

  const tokenHeaders: Record<string, string> = {
    'x-app-key': CRM_APP_KEY,
    'x-os': 'web',
    jwtalias,
    jwtmask,
    referer: 'https://mgt.bluettipower.com/',
    accept: 'application/json, text/plain, */*',
    'user-agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  };
  if (jsessionMatch) {
    tokenHeaders.cookie = jsessionMatch[0];
  }

  const tokenRes = await fetch(SSO_TOKEN_URL, {
    method: 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    headers: tokenHeaders,
  });

  const tokenBody = tokenRes.ok ? await tokenRes.json() : null;
  const freshToken = String(tokenBody?.data?.token || '').trim();
  if (!freshToken) {
    throw new CrmAuthError(
      `Bluetti SSO token exchange failed (HTTP ${tokenRes.status}, code=${tokenBody?.code ?? 'none'}).`
    );
  }

  return freshToken;
}

function buildCrmHeaders(token: string, jsonBody = false): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: token.trim(),
    'x-app-key': '17C10D66B85BCB6F56D587FAA5B',
    'x-os': 'web',
    accept: 'application/json, text/plain, */*',
    referer: 'https://mgt.bluettipower.com/',
    'user-agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  };
  if (jsonBody) {
    headers['content-type'] = 'application/json';
  }
  return headers;
}

export class CrmAuthError extends Error {
  constructor(message = 'Bluetti CRM session token expired or unauthorized (401).') {
    super(message);
    this.name = 'CrmAuthError';
  }
}

function checkAuthFailure(res: Response, body?: any) {
  if (res.status === 401 || res.status === 403) {
    throw new CrmAuthError(`CRM HTTP ${res.status}: token expired or invalid.`);
  }
  if (!body || typeof body !== 'object') return;

  const codeStr = String(body.code ?? body.msgCode ?? '').trim().toUpperCase();
  const msgStr = String(body.message ?? body.msg ?? '').trim();
  const msgLower = msgStr.toLowerCase();

  const authCodes = new Set([
    '401',
    '403',
    '801',
    '802',
    '803',
    '804',
    '805',
    '10001',
    '40100',
    'UNAUTHORIZED',
    'TOKEN_EXPIRED',
  ]);

  const looksLikeAuthMsg =
    msgLower.includes('token') ||
    msgLower.includes('expired') ||
    msgLower.includes('unauthoriz') ||
    msgLower.includes('login') ||
    msgStr.includes('登录') ||
    msgStr.includes('失效') ||
    msgStr.includes('过期') ||
    msgStr.includes('认证');

  if (authCodes.has(codeStr) || (body.data == null && looksLikeAuthMsg)) {
    throw new CrmAuthError(
      msgStr
        ? `Bluetti CRM session expired (${codeStr || 'auth'}): ${msgStr}`
        : `Bluetti CRM session token expired (code ${codeStr || '803'}). Refreshing token is required.`
    );
  }
}

// ── 1. Allotment Detail (existing) ───────────────────────────
export interface ScrapedOrderDetail {
  allotNo: string;
  allotTime: string;
  allotStatus: string;
  sender: string;
  receiver: string;
  transferType: string;
  serializedItems: Array<{
    sn: string;
    paygoNo: string;
    sku: string;
    quantity: number;
    status: string;
  }>;
  partsItems: Array<{
    sku: string;
    quantity: number;
  }>;
}

export async function fetchCrmOrderDetail(
  allotNo: string,
  token: string
): Promise<ScrapedOrderDetail | null> {
  const url = `${DETAIL_API_ENDPOINT}?allotNo=${encodeURIComponent(allotNo.trim())}`;

  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: buildCrmHeaders(token, false),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });

    const body = res.ok ? await res.json() : null;
    checkAuthFailure(res, body);
    if (!res.ok || !body?.data) return null;
    const d = body.data;

    return {
      allotNo: d.allotNo || allotNo,
      allotTime: d.allotTime || '',
      allotStatus: d.allotStatusMessage || '',
      sender: d.fromName || '',
      receiver: d.toName || '',
      transferType: d.allotTypeMessage || '',
      serializedItems: (d.equipmentList || [])
        .map((eq: any) => ({
          sn: String(eq.sn || '').trim(),
          paygoNo: String(eq.paygo_no || eq.payGoNo || '').trim(),
          sku: String(eq.sku || '').trim(),
          quantity: Number(eq.receivedQuantity || eq.actualQuantity || 1),
          status: String(eq.receivedStatusMessage || '').trim(),
        }))
        .filter((x: any) => Boolean(x.sn)),
      partsItems: (d.partsList || [])
        .map((pt: any) => ({
          sku: String(pt.sku || '').trim(),
          quantity: Number(
            pt.receivedQuantity || pt.actualQuantity || pt.applyForQuantity || 0
          ),
        }))
        .filter((x: any) => Boolean(x.sku) && x.quantity > 0),
    };
  } catch (err) {
    if (err instanceof CrmAuthError) throw err;
    console.error(`Error fetching CRM order detail for ${allotNo}:`, err);
    return null;
  }
}

// ── 2. Transfers / Allotments List Page ──────────────────────
export interface CrmAllotmentSummary {
  allotNo: string;
  allotTime: string;
  allotStatus: string;
  sender: string;
  receiver: string;
  transferType: string;
  quantity: number;
}

export async function fetchCrmAllotmentsPage(
  token: string,
  opts: {
    pageNo?: number;
    pageSize?: number;
    allotStartTime?: string;
    allotEndTime?: string;
  } = {}
): Promise<{ rows: CrmAllotmentSummary[]; total: number; totalPages: number }> {
  const res = await fetch(ALLOT_PAGE_ENDPOINT, {
    method: 'POST',
    headers: buildCrmHeaders(token, true),
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      allotNo: '',
      allotStartTime: opts.allotStartTime || '',
      allotEndTime: opts.allotEndTime || '',
      allotType: '',
      repertoryIOType: '',
      warehousesId: '',
      allotStatus: '',
      sku: '',
      payGoNo: '',
      sn: '',
      pageNo: opts.pageNo ?? 1,
      pageSize: opts.pageSize ?? 50,
    }),
  });

  const body = res.ok ? await res.json() : null;
  checkAuthFailure(res, body);
  if (!res.ok || !body?.data) {
    const detail = body ? ` [code=${body.code ?? body.msgCode ?? 'none'} msg=${body.message ?? body.msg ?? 'none'}]` : '';
    throw new Error(`Failed to fetch CRM allotments page (HTTP ${res.status})${detail}`);
  }

  const content: any[] = body.data.content || [];
  const rows: CrmAllotmentSummary[] = content
    .map((r) => ({
      allotNo: String(r.allotNo || '').trim(),
      allotTime: String(r.allotTime || r.creTime || '').trim(),
      allotStatus: String(r.allotStatusMessage || '').trim(),
      sender: String(r.fromName || '').trim(),
      receiver: String(r.toName || '').trim(),
      transferType: String(r.allotTypeMessage || '').trim(),
      quantity: Number(r.number || 0),
    }))
    .filter((r) => Boolean(r.allotNo));

  return {
    rows,
    total: Number(body.data.totalElements || rows.length),
    totalPages: Number(body.data.totalPages || 1),
  };
}

// ── 3. Sales Orders List Page ────────────────────────────────
export interface CrmSaleRecord {
  orderNo: string;
  orderDate: string;
  customerName: string;
  dsaName: string;
  commissionName: string;
  branch: string;
  sn: string;
  productName: string;
  productDetail: string;
  orderStatus: string;
  amountPaid: number;
}

export async function fetchCrmSalesPage(
  token: string,
  opts: {
    pageNo?: number;
    pageSize?: number;
    startTime?: string;
    endTime?: string;
    orderNo?: string;
  } = {}
): Promise<{ rows: CrmSaleRecord[]; total: number; totalPages: number }> {
  const res = await fetch(SALES_PAGE_ENDPOINT, {
    method: 'POST',
    headers: buildCrmHeaders(token, true),
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      orderNo: opts.orderNo || '',
      sn: '',
      contractNo: '',
      startTime: opts.startTime || '',
      endTime: opts.endTime || '',
      orderStatus: '',
      commissionUid: '',
      serviceId: '',
      payGoNo: '',
      flag: '',
      deviceModel: '',
      dotId: '',
      firstPaymentStartTime: '',
      firstPaymentEndTime: '',
      paymentEndTime: '',
      minDay: '',
      maxDay: '',
      pageNo: opts.pageNo ?? 1,
      pageSize: opts.pageSize ?? 50,
    }),
  });

  const body = res.ok ? await res.json() : null;
  checkAuthFailure(res, body);
  if (!res.ok || !body?.data) {
    throw new Error(`Failed to fetch CRM sales page (HTTP ${res.status})`);
  }

  const content: any[] = body.data.content || [];
  const rows: CrmSaleRecord[] = content
    .map((r) => {
      const goodsBO = r.goGoodsBO || {};
      const detailList: any[] = goodsBO.goGoodsDetailBOList || [];
      const productDetail =
        detailList.length > 0
          ? detailList
            .map(
              (d) =>
                `${String(d.goodsDetailSku || '').trim()}*${Number(d.goodsDetailQuantity || 1)}`
            )
            .filter(Boolean)
            .join(',')
          : String(r.goodsDetail || '').trim();

      return {
        orderNo: String(r.orderNo || '').trim(),
        orderDate: String(r.orderDate || r.creTime || '').trim(),
        customerName: String(r.name || '').trim(),
        dsaName: String(r.serviceName || r.commissionName || '').trim(),
        commissionName: String(r.commissionName || '').trim(),
        branch: String(r.dotName || '').trim(),
        sn: String(r.sn || '').trim(),
        productName: String(goodsBO.goodsName || r.product || '').trim(),
        productDetail,
        orderStatus: String(r.orderStatusText || '').trim(),
        amountPaid: Number(r.amountPaid || 0),
      };
    })
    .filter((r) => Boolean(r.orderNo));

  return {
    rows,
    total: Number(body.data.totalElements || rows.length),
    totalPages: Number(body.data.totalPages || 1),
  };
}

// ── 4. After-Sales Management List Page & Detail ─────────────
export interface CrmAftersalesRecord {
  id: string;
  aftersalesOrderNo: string;
  salesOrderNo: string;
  applicationDate: string;
  branch: string;
  customerName: string;
  dsaName: string;
  businessManager: string;
  productName: string;
  deviceSku: string;
  oldSerialNumber: string;
  newSerialNumber: string;
  workOrderType: string;
  auditStatus: string;
  replacementStatus: string;
}

const AFTERSALES_DETAIL_ENDPOINT = `${CRM_BASE}/afterSalesManage/detail`;

function mapAftersalesStatus(status: unknown): string {
  const n = Number(status);
  if (n === 2) return 'Approved';
  if (n === 1) return 'Pending Audit';
  if (n === 3 || n === 4) return 'Rejected / Closed';
  return status !== null && status !== undefined && String(status) !== '' ? String(status) : '';
}

function mapAftersalesState(state: unknown): string {
  const n = Number(state);
  if (n === 2) return 'Completed';
  if (n === 1) return 'In Progress';
  if (n === 0) return 'Not Started';
  return state !== null && state !== undefined && String(state) !== '' ? String(state) : '';
}

export async function fetchCrmAftersalesDetail(
  id: string,
  token: string
): Promise<{
  oldSn: string;
  newSn: string;
  deviceSku: string;
  returnLocation: string;
} | null> {
  if (!id) return null;
  try {
    const res = await fetch(`${AFTERSALES_DETAIL_ENDPOINT}?id=${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: buildCrmHeaders(token, false),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
    const body = res.ok ? await res.json() : null;
    checkAuthFailure(res, body);
    const d = body?.data;
    if (!d) return null;

    const goodsDetail: any[] = Array.isArray(d.goodsDetail) ? d.goodsDetail : [];
    const primaryDevice =
      goodsDetail.find((g) => Number(g.goodsDetailType) === 1) || goodsDetail[0];

    return {
      oldSn: String(d.oldSn || '').trim(),
      newSn: String(d.newSn || '').trim(),
      deviceSku: String(primaryDevice?.goodsDetailSku || '').trim(),
      returnLocation: String(d.returnLocation || '').trim(),
    };
  } catch (err) {
    if (err instanceof CrmAuthError) throw err;
    return null;
  }
}

export async function fetchCrmAftersalesPage(
  token: string,
  opts: {
    pageNo?: number;
    pageSize?: number;
    startTime?: string;
    endTime?: string;
  } = {}
): Promise<{ rows: CrmAftersalesRecord[]; total: number; totalPages: number }> {
  const res = await fetch(AFTERSALES_PAGE_ENDPOINT, {
    method: 'POST',
    headers: buildCrmHeaders(token, true),
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
    body: JSON.stringify({
      afterSalesType: '',
      cerByName: '',
      externalCustomerId: '',
      customerName: '',
      goodsName: '',
      orderNo: '',
      status: '',
      startTime: opts.startTime || '',
      endTime: opts.endTime || '',
      pageNo: opts.pageNo ?? 1,
      pageSize: opts.pageSize ?? 50,
      totalPage: 0,
    }),
  });

  const body = res.ok ? await res.json() : null;
  checkAuthFailure(res, body);
  if (!res.ok || !body?.data) {
    throw new Error(`Failed to fetch CRM after-sales page (HTTP ${res.status})`);
  }

  const content: any[] = body.data.content || [];
  const rows: CrmAftersalesRecord[] = content
    .map((r) => ({
      id: String(r.id || '').trim(),
      aftersalesOrderNo: String(
        r.afterSalesNo || r.afterSalesOrderNo || r.workOrderNo || r.id || ''
      ).trim(),
      salesOrderNo: String(r.orderNo || r.salesOrderNo || '').trim(),
      applicationDate: String(r.creTime || r.applicationDate || r.createTime || '').trim(),
      branch: String(r.dotName || r.branch || r.siteName || '').trim(),
      customerName: String(r.customerName || '').trim(),
      dsaName: String(r.commissionName || r.serviceName || r.salesRepName || '').trim(),
      businessManager: String(r.creByName || r.cerByName || r.businessManager || '').trim(),
      productName: String(r.goodsName || r.productName || '').trim(),
      deviceSku: String(r.sku || r.deviceSku || '').trim(),
      oldSerialNumber: String(r.oldSn || r.sn || r.oldSerialNumber || '').trim(),
      newSerialNumber: String(r.newSn || r.replaceSn || r.newSerialNumber || '').trim(),
      workOrderType: String(
        r.afterSalesTypeText || r.afterSalesTypeMessage || r.workOrderType || ''
      ).trim(),
      auditStatus: String(
        r.auditStatusMessage || r.statusMessage || mapAftersalesStatus(r.status)
      ).trim(),
      replacementStatus: String(
        r.replaceStatusMessage || r.replacementStatus || mapAftersalesState(r.state)
      ).trim(),
    }))
    .filter((r) => Boolean(r.aftersalesOrderNo));

  return {
    rows,
    total: Number(body.data.totalElements || rows.length),
    totalPages: Number(body.data.totalPages || 1),
  };
}

// ── 5. Staff Roster (Customer Management -> SCR&DSA) ─────────
export interface CrmStaffMember {
  crmRecordId: string;
  crmUid: string;
  crmCode: string;
  staffName: string;
  branch: string;
  telephone: string | null;
  crmRole: 'SCR' | 'DSA' | 'SCR,DSA';
  isActive: boolean;
  repertoryCount: number;
}

export async function fetchCrmStaffList(token: string): Promise<CrmStaffMember[]> {
  const byKey = new Map<string, CrmStaffMember>();
  const pageSize = 500;

  const fetchPage = async (pageNo: number) => {
    const res = await fetch(STAFF_PAGE_ENDPOINT, {
      method: 'POST',
      headers: buildCrmHeaders(token, true),
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        customerNatureList: [10, 11],
        pageNo,
        pageSize,
      }),
    });
    const body = res.ok ? await res.json() : null;
    checkAuthFailure(res, body);
    if (!res.ok || !body?.data) return { content: [] as any[], totalPages: 1 };
    return {
      content: (body.data.content || []) as any[],
      totalPages: Number(body.data.totalPages || 1),
    };
  };

  const first = await fetchPage(1);
  const allRows: any[] = [...first.content];

  // Fetch remaining pages in parallel batches of 3 (typically 5-6 total pages for ~2,600 staff)
  const totalPages = Math.min(first.totalPages, 20);
  for (let p = 2; p <= totalPages; p += 3) {
    const batchNums: number[] = [];
    for (let k = p; k < p + 3 && k <= totalPages; k++) batchNums.push(k);
    const pages = await Promise.all(batchNums.map((n) => fetchPage(n)));
    for (const pg of pages) {
      allRows.push(...pg.content);
    }
  }

  for (const r of allRows) {
    const name = String(r.name || '').trim();
    if (!name) continue;
    const recordId = String(r.id || '').trim();
    const uid = String(r.uid || r.id || '').trim();
    const crmCode = String(r.no || '').trim();
    const repertoryCount = Number(r.repertoryCount || 0);
    // Use CRM "Sales Outlet" (dot) as the authoritative branch
    const salesOutlet = String(r.dot || '').trim();
    const natures: number[] = Array.isArray(r.customerNature) ? r.customerNature : [];
    const hasScr = natures.includes(10);
    const hasDsa = natures.includes(11);
    const crmRole: 'SCR' | 'DSA' | 'SCR,DSA' =
      hasScr && hasDsa ? 'SCR,DSA' : hasScr ? 'SCR' : 'DSA';
    const isActive =
      r.enable === 1 ||
      (r.enable !== 0 && String(r.enableName || '').toLowerCase() !== 'abnormal');

    const dedupeKey = crmCode || uid || `${name.toLowerCase()}:::${salesOutlet.toLowerCase()}`;
    const prev = byKey.get(dedupeKey);
    if (prev) {
      if (prev.crmRole !== crmRole) {
        prev.crmRole = 'SCR,DSA';
      }
      if ((!prev.branch || prev.branch === 'Other') && salesOutlet) {
        prev.branch = salesOutlet;
      }
      if (!prev.telephone && r.telephone) {
        prev.telephone = String(r.telephone).trim();
      }
      if (isActive) prev.isActive = true;
      if (repertoryCount > prev.repertoryCount) prev.repertoryCount = repertoryCount;
      if (!prev.crmRecordId && recordId) prev.crmRecordId = recordId;
    } else {
      byKey.set(dedupeKey, {
        crmRecordId: recordId,
        crmUid: uid,
        crmCode,
        staffName: name,
        branch: salesOutlet || 'Other',
        telephone: r.telephone ? String(r.telephone).trim() : null,
        crmRole,
        isActive,
        repertoryCount,
      });
    }
  }

  return Array.from(byKey.values());
}

// ── 6. Live CRM Master Device Inventory (Stock Management -> Inventory Management) ──
export interface CrmRepertoryDeviceRow {
  sn: string;
  sku: string;
  product: string;
  payGoNo: string;
  type: number;
  typeName: string;
  deviceTypeName: string;
  holderUid: string;
  ownerName: string;
  facilitatorUid: string;
  facilitatorName: string;
  salesHolder: string;
  orderNo: string;
  daysHeld: number;
  creTime: string;
}

export async function fetchCrmRepertoryByType(
  token: string,
  type: number,
  pageSize = 500
): Promise<{ rows: CrmRepertoryDeviceRow[]; total: number }> {
  const fetchPage = async (pageNo: number) => {
    const res = await fetch(REPERTORY_MANAGER_PAGE_ENDPOINT, {
      method: 'POST',
      headers: buildCrmHeaders(token, true),
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify({
        condition: '',
        deviceType: '',
        dotId: '',
        endTime: '',
        facilitator: '',
        pageNo,
        pageSize,
        payGoNo: '',
        product: '',
        salesHolder: '',
        sku: '',
        sn: '',
        startTime: '',
        type,
      }),
    });
    const body = res.ok ? await res.json() : null;
    checkAuthFailure(res, body);
    if (!res.ok || !body?.data) {
      return { content: [] as any[], totalElements: 0, totalPages: 1 };
    }
    return {
      content: (body.data.content || []) as any[],
      totalElements: Number(body.data.totalElements || 0),
      totalPages: Number(body.data.totalPages || 1),
    };
  };

  const first = await fetchPage(1);
  const allRaw: any[] = [...first.content];
  const totalPages = Math.min(first.totalPages, 25);

  for (let p = 2; p <= totalPages; p += 4) {
    const batch: number[] = [];
    for (let k = p; k < p + 4 && k <= totalPages; k++) batch.push(k);
    const pages = await Promise.all(batch.map((n) => fetchPage(n)));
    for (const pg of pages) allRaw.push(...pg.content);
  }

  const rows: CrmRepertoryDeviceRow[] = allRaw
    .map((d) => ({
      sn: String(d.sn || '').trim(),
      sku: String(d.sku || '').trim(),
      product: String(d.product || '').trim(),
      payGoNo: String(d.payGoNo || '').trim(),
      type: Number(d.type ?? type),
      typeName: String(d.typeName || '').trim(),
      deviceTypeName: String(d.deviceTypeName || '').trim(),
      holderUid: String(d.holder || '').trim(),
      ownerName: String(d.ownerName || '').trim(),
      facilitatorUid: String(d.facilitator || '').trim(),
      facilitatorName: String(d.facilitatorName || '').trim(),
      salesHolder: String(d.salesHolder || '').trim(),
      orderNo: String(d.orderNo || '').trim(),
      daysHeld: Number(d.daysHeld || 0),
      creTime: String(d.creTime || '').trim(),
    }))
    .filter((r) => Boolean(r.sn));

  return { rows, total: first.totalElements || rows.length };
}

// ── 7. Live Per-Staff PAYGO Wallet (SCR & DSA -> Inventory Modal) ──
export interface CrmStaffWalletDevice {
  sn: string;
  sku: string;
  payGoNo: string;
  daysHeld: number;
  modTime: string;
  creTime: string;
  type: number;
  condition: number;
}

export async function fetchCrmStaffMineRepertory(
  token: string,
  uid: string
): Promise<CrmStaffWalletDevice[]> {
  if (!uid) return [];
  const fetchPage = async (pageNo: number) => {
    const res = await fetch(MINE_REPERTORY_PAGE_ENDPOINT, {
      method: 'POST',
      headers: buildCrmHeaders(token, true),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ uid, pageNo, pageSize: 200 }),
    });
    const body = res.ok ? await res.json() : null;
    checkAuthFailure(res, body);
    if (!res.ok || !body?.data) return { content: [] as any[], totalPages: 1 };
    return {
      content: (body.data.content || []) as any[],
      totalPages: Number(body.data.totalPages || 1),
    };
  };

  const first = await fetchPage(1);
  const allRaw: any[] = [...first.content];
  const totalPages = Math.min(first.totalPages, 15);
  for (let p = 2; p <= totalPages; p += 3) {
    const batch: number[] = [];
    for (let k = p; k < p + 3 && k <= totalPages; k++) batch.push(k);
    const pages = await Promise.all(batch.map((n) => fetchPage(n)));
    for (const pg of pages) allRaw.push(...pg.content);
  }

  return allRaw
    .map((d) => ({
      sn: String(d.sn || '').trim(),
      sku: String(d.sku || '').trim(),
      payGoNo: String(d.payGoNo || '').trim(),
      daysHeld: Number(d.daysHeld || 0),
      modTime: String(d.modTime || '').trim(),
      creTime: String(d.creTime || '').trim(),
      type: Number(d.type ?? 0),
      condition: Number(d.condition ?? 0),
    }))
    .filter((d) => Boolean(d.sn));
}

// ── 8. Live Per-Staff Accessories Wallet (SCR & DSA -> Inventory Modal -> partsPage) ──
export interface CrmStaffAccessoryRow {
  sku: string;
  quantity: number;
}

export async function fetchCrmStaffParts(
  token: string,
  uid: string
): Promise<CrmStaffAccessoryRow[]> {
  if (!uid) return [];
  try {
    const res = await fetch(CUSTOMER_PARTS_PAGE_ENDPOINT, {
      method: 'POST',
      headers: buildCrmHeaders(token, true),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ uid, pageNo: 1, pageSize: 100 }),
    });
    const body = res.ok ? await res.json() : null;
    checkAuthFailure(res, body);
    if (!res.ok || !body?.data) return [];
    const content: any[] = body.data.content || [];
    const bySku = new Map<string, number>();
    for (const r of content) {
      const sku = String(r.sku || '').trim().toUpperCase();
      const qty = Number(r.number ?? r.quantity ?? 0);
      if (sku && qty > 0) {
        bySku.set(sku, (bySku.get(sku) || 0) + qty);
      }
    }
    return Array.from(bySku.entries()).map(([sku, quantity]) => ({ sku, quantity }));
  } catch (err) {
    if (err instanceof CrmAuthError) throw err;
    return [];
  }
}
