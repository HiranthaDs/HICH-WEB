"""Administrator financial exports; no credentials, tokens or stored files."""
import csv
import io
import json
from datetime import datetime, timezone
from decimal import Decimal
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell

from ..data import db_failure, retry_database_read, rows
from ..dependencies import Principal, current_admin
from ..supabase_client import SupabaseGateway, get_supabase

router = APIRouter(prefix="/backups", tags=["backups"])
TABLES = {
    "clients": "id,name,company,email,phone,address,status,notes,created_at,updated_at",
    "invoices": "id,invoice_number,client_id,agreement_id,project_title,currency,project_value,status,issue_date,due_date,payment_method,notes,renewal_amount,renewal_currency,renewal_due_date,invoice_kind,renewal_source_invoice_id,renewal_period_date,renewal_items,renewal_late_fee,renewal_late_fee_accepted,revision,deleted_at,created_at,updated_at",
    "invoice_milestones": "id,invoice_id,title,description,amount,due_date,status,position,created_at,updated_at",
    "payments": "id,invoice_id,milestone_id,receipt_number,amount,currency,method,reference,paid_at,date_confirmed,notes,created_at,updated_at",
}
MONEY = {"amount", "project_value", "renewal_amount", "renewal_late_fee"}


def collect_financial_records(gateway):
    tables = {}
    for table, columns in TABLES.items():
        records = []
        expected = None
        while True:
            result = retry_database_read(lambda: gateway.service.table(table).select(columns, count="exact")
                                         .order("id").range(len(records), len(records) + 499).execute())
            count = result.count
            if count is None or (expected is not None and count != expected):
                raise HTTPException(409, "Records changed during export. Retry the backup.")
            expected = count
            page = rows(result)
            records.extend(page)
            if len(records) == expected:
                break
            if not page or len(records) > expected:
                raise HTTPException(502, "Incomplete backup data. Retry the download.")
        if len({record["id"] for record in records}) != expected:
            raise HTTPException(409, "Records changed during export. Retry the backup.")
        tables[table] = records
    return tables


def text_value(value):
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return "" if value is None else str(value)


def render_export(tables, format, exported_at):
    if format == "json":
        return json.dumps({"version": 1, "exported_at": exported_at, "scope": "financial records",
                           "tables": tables}, ensure_ascii=False, default=str).encode("utf-8"), "application/json"
    if format == "csv":
        headers = ["record_type", "exported_at"] + list(dict.fromkeys(column for columns in TABLES.values() for column in columns.split(",")))
        output = io.StringIO(newline="")
        writer = csv.DictWriter(output, fieldnames=headers)
        writer.writeheader()
        for table, records in tables.items():
            for record in records:
                safe = {}
                for key, value in record.items():
                    text = text_value(value)
                    # Spreadsheet applications must never execute client input.
                    if text.lstrip().startswith(("=", "+", "-", "@")) or text.startswith(("\t", "\r", "\n")):
                        text = "'" + text
                    safe[key] = text
                writer.writerow({"record_type": table, "exported_at": exported_at, **safe})
        return output.getvalue().encode("utf-8-sig"), "text/csv; charset=utf-8"
    workbook = Workbook(write_only=True)
    info = workbook.create_sheet("Export information")
    info.append(["Exported at (UTC)", exported_at])
    info.append(["Scope", "Clients, invoices (including deleted), stages and receipts. No files or authentication data."])
    info.append(["Consistency", "Export reads tables sequentially. Pause payment editing while making a backup."])
    for table, columns in TABLES.items():
        sheet = workbook.create_sheet(table)
        headers = columns.split(",")
        sheet.freeze_panes = "A2"
        sheet.append(headers)
        for record in tables[table]:
            cells = []
            for key in headers:
                value = record.get(key)
                cell = WriteOnlyCell(sheet)
                if key in MONEY and value is not None:
                    cell.value = Decimal(str(value))
                    cell.number_format = '#,##0.00'
                else:
                    cell.value = text_value(value)
                    cell.data_type = "s"
                cells.append(cell)
            sheet.append(cells)
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@router.get("/financial/{format}")
def financial_backup(format: Literal["csv", "xlsx", "json"],
                     principal: Principal = Depends(current_admin),
                     gateway: SupabaseGateway = Depends(get_supabase)):
    if principal.role != "admin":
        raise HTTPException(403, "Only administrators can download financial backups")
    now = datetime.now(timezone.utc)
    try:
        tables = collect_financial_records(gateway)
        content, media_type = render_export(tables, format, now.isoformat())
    except HTTPException:
        raise
    except Exception as exc:
        raise db_failure(exc, "create the financial backup") from exc
    return Response(content, media_type=media_type, headers={
        "Content-Disposition": f'attachment; filename="hich-financial-backup-{now:%Y%m%d-%H%M%S}.{format}"',
        "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
    })
