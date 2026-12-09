import csv
import io
import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.routers.backups import TABLES, collect_financial_records, render_export, router
from app.dependencies import current_admin
from app.supabase_client import get_supabase


def test_exports_preserve_receipts_and_money_without_formulas():
    tables = {table: [] for table in TABLES}
    tables['clients'] = [{'id': 'client', 'name': '=HYPERLINK("bad")'}]
    tables['payments'] = [{'id': 'receipt', 'invoice_id': 'invoice', 'receipt_number': 'RCT-00000001', 'amount': '1234.50', 'currency': 'LKR'}]
    content, _ = render_export(tables, 'json', '2026-12-09')
    assert json.loads(content)['tables'] == tables
    content, _ = render_export(tables, 'csv', '2026-12-09')
    records = list(csv.DictReader(io.StringIO(content.decode('utf-8-sig'))))
    assert records[0]['name'].startswith("'=")
    assert records[1]['amount'] == '1234.50'
    assert records[1]['record_type'] == 'payments'
    content, _ = render_export(tables, 'xlsx', '2026-12-09')
    book = load_workbook(io.BytesIO(content))
    assert book['clients']['B2'].data_type == 's'
    headers = [cell.value for cell in book['payments'][1]]
    amount = book['payments'].cell(2, headers.index('amount') + 1)
    assert amount.value == 1234.5
    assert amount.number_format == '#,##0.00'
    assert book['payments'].max_row == 2


class Query:
    def __init__(self, records, fail=False):
        self.records, self.fail = records, fail
    def select(self, *args, **kwargs): return self
    def order(self, *args): return self
    def range(self, start, end):
        self.start, self.end = start, end
        return self
    def execute(self):
        if self.fail and self.start:
            raise RuntimeError('connection failed')
        return SimpleNamespace(data=self.records[self.start:self.end + 1], count=len(self.records))


def gateway(fail=False):
    return SimpleNamespace(service=SimpleNamespace(table=lambda table: Query([{'id': str(i)} for i in range(501)], fail)))


def test_export_paginates_all_records_and_rejects_partial_backup():
    data = collect_financial_records(gateway())
    assert all(len(records) == 501 for records in data.values())
    with pytest.raises(RuntimeError):
        collect_financial_records(gateway(True))


def test_backup_requires_admin_and_download_has_no_cache():
    app = FastAPI()
    app.include_router(router)
    app.dependency_overrides[get_supabase] = gateway
    def unauthenticated(): raise HTTPException(401, 'Authentication required')
    app.dependency_overrides[current_admin] = unauthenticated
    client = TestClient(app)
    assert client.get('/backups/financial/json').status_code == 401
    app.dependency_overrides[current_admin] = lambda: SimpleNamespace(role='staff')
    assert client.get('/backups/financial/json').status_code == 403
    app.dependency_overrides[current_admin] = lambda: SimpleNamespace(role='admin')
    result = client.get('/backups/financial/json')
    assert result.status_code == 200
    assert result.headers['cache-control'] == 'no-store'
    assert '.json' in result.headers['content-disposition']
    assert len(result.json()['tables']['payments']) == 501
