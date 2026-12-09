/* ConfiCel Accounting Data Layer
 * Provider-neutral contract shared by QuickBooks, Xero and future accounting adapters.
 * This module never stores credentials or calls provider APIs directly.
 */
(() => {
  'use strict';
  const ENTITY_TYPES = Object.freeze([
    'company','customer','supplier','item','account','quotation','purchase_order',
    'sales_order','invoice','bill','credit_note','debit_note','goods_receipt',
    'delivery_challan','payment','bill_payment','refund','journal_entry','other'
  ]);
  const providers = new Map();
  const normalizeText = value => String(value ?? '').toLowerCase()
    .replace(/&/g,' and ').replace(/[^a-z0-9]+/g,' ').trim().replace(/\\s+/g,' ');

  function normalizeRecord(provider, companyId, entityType, record) {
    if (!ENTITY_TYPES.includes(entityType)) throw new Error('Unsupported accounting entity type: ' + entityType);
    if (!record || typeof record !== 'object') throw new Error('Accounting record must be an object.');
    return Object.freeze({
      source: 'accounting',
      provider: String(provider),
      companyId: String(companyId),
      entityType,
      externalId: String(record.externalId ?? record.id ?? ''),
      documentNumber: String(record.documentNumber ?? record.docNumber ?? ''),
      partyName: String(record.partyName ?? record.customerName ?? record.supplierName ?? ''),
      partyRole: String(record.partyRole ?? ''),
      transactionDate: String(record.transactionDate ?? record.date ?? ''),
      dueDate: String(record.dueDate ?? ''),
      currency: String(record.currency ?? ''),
      total: record.total == null ? null : Number(record.total),
      balance: record.balance == null ? null : Number(record.balance),
      status: String(record.status ?? ''),
      lines: Array.isArray(record.lines) ? record.lines : [],
      raw: record.raw ?? record
    });
  }

  function registerProvider(providerId, adapter) {
    const id = String(providerId || '').trim().toLowerCase();
    if (!id || !adapter || typeof adapter.searchRecords !== 'function') {
      throw new Error('An accounting provider needs an ID and searchRecords adapter.');
    }
    providers.set(id, adapter);
  }

  async function searchAll(options = {}) {
    const providerIds = options.providers || [...providers.keys()];
    const entityTypes = options.entityTypes || ENTITY_TYPES;
    const results = [];
    const errors = [];
    for (const providerId of providerIds) {
      const adapter = providers.get(String(providerId).toLowerCase());
      if (!adapter) { errors.push({provider:providerId,error:'Provider is not connected or registered.'}); continue; }
      try {
        const response = await adapter.searchRecords({
          companyId: options.companyId,
          entityTypes,
          query: options.query || '',
          document: options.document || null
        });
        const records = Array.isArray(response?.records) ? response.records : [];
        records.forEach(record => results.push(normalizeRecord(providerId, options.companyId, record.entityType, record)));
        if (response?.errors) errors.push(...response.errors.map(error => ({provider:providerId,...error})));
      } catch (error) {
        errors.push({provider:providerId,error:error?.message || 'Accounting search failed.'});
      }
    }
    return {records:results, errors, providersSearched:providerIds.filter(id=>providers.has(String(id).toLowerCase()))};
  }

  window.ConfiCelAccounting = Object.freeze({
    entityTypes: ENTITY_TYPES,
    normalizeText,
    normalizeRecord,
    registerProvider,
    searchAll,
    get providers() { return [...providers.keys()]; }
  });
})();
