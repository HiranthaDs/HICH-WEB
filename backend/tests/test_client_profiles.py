from copy import deepcopy
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from app.routers.clients import get_client_profile, list_clients


class Query:
    def __init__(self, records):
        self.records = records
        self.filters = []
        self.start, self.end = 0, None

    def is_(self, name, value):
        assert value == "null"
        self.filters.append(lambda row: row.get(name) is None)
        return self

    def select(self, _): return self
    def order(self, *_, **__): return self
    def eq(self, key, value):
        self.filters.append(lambda row: row.get(key) == value)
        return self
    def neq(self, key, value):
        self.filters.append(lambda row: row.get(key) != value)
        return self
    def in_(self, key, values):
        self.filters.append(lambda row: row.get(key) in values)
        return self
    def range(self, start, end):
        self.start, self.end = start, end + 1
        return self
    def limit(self, limit):
        self.end = limit
        return self
    def execute(self):
        result = [deepcopy(row) for row in self.records if all(test(row) for test in self.filters)]
        return SimpleNamespace(data=result[self.start:self.end])


def gateway(data):
    data.setdefault("proposals", [])
    data.setdefault("agreements", [])
    data.setdefault("document_open_counts", [])
    return SimpleNamespace(service=SimpleNamespace(table=lambda table: Query(data[table])))


def test_profile_loads_all_documents_and_never_another_clients_history():
    client_id, other_id = uuid4(), uuid4()
    invoices = [{"id": str(uuid4()), "client_id": str(client_id), "project_value": "20.50", "currency": "GBP", "status": "sent", "payments": []} for _ in range(501)]
    invoices.append({"id": str(uuid4()), "client_id": str(other_id), "project_value": "999", "status": "sent"})
    agreements = [{"id": str(uuid4()), "client_id": str(client_id), "title": "Client agreement"}, {"id": str(uuid4()), "client_id": str(other_id), "title": "Other client agreement"}]
    proposals = [{"id": str(uuid4()), "client_id": str(client_id), "title": "Client proposal"}, {"id": str(uuid4()), "client_id": str(other_id), "title": "Other client proposal"}]
    client = {"id": str(client_id), "name": "Invoice client", "address": "Colombo", "notes": "Admin note"}
    counts = [
        {"document_type": "agreement", "document_id": agreements[0]["id"], "open_count": 4, "last_opened_at": "2026-10-14T08:00:00Z"},
        {"document_type": "proposal", "document_id": proposals[0]["id"], "open_count": 2, "last_opened_at": "2026-10-14T07:00:00Z"},
        {"document_type": "agreement", "document_id": agreements[1]["id"], "open_count": 9},
    ]
    result = get_client_profile(client_id, None, gateway({"clients": [client], "invoices": invoices, "agreements": agreements, "proposals": proposals,
                                                   "document_open_counts": counts}))["profile"]
    assert result["client"] == client
    assert len(result["invoices"]) == 501
    assert all(row["client_id"] == str(client_id) for row in result["invoices"])
    assert result["invoices"][0]["amount"] == "20.50"
    assert result["invoices"][0]["balance_due"] == "20.50"
    assert len(result["agreements"]) == 1
    assert result["agreements"][0]["title"] == "Client agreement"
    assert "view_count" not in result["agreements"][0]
    assert len(result["proposals"]) == 1
    assert result["proposals"][0]["title"] == "Client proposal"
    assert result["proposals"][0]["view_count"] == 2


def test_unknown_client_profile_returns_not_found():
    with pytest.raises(HTTPException) as error:
        get_client_profile(uuid4(), None, gateway({"clients": []}))
    assert error.value.status_code == 404


def test_client_list_marks_only_proposal_only_clients_without_hiding_project_clients():
    proposal_id, project_id, domain_id, agreement_id = [str(uuid4()) for _ in range(4)]
    data = {
        "clients": [{"id": proposal_id, "name": "Prospect"}, {"id": project_id, "name": "Customer"}, {"id": domain_id, "name": "Domain customer", "metadata": {"domain": {"domain": "example.com"}}}, {"id": agreement_id, "name": "Agreement customer"}],
        "invoices": [{"id": str(uuid4()), "client_id": project_id, "invoice_kind": "project", "project_value": "100", "currency": "USD", "status": "paid"}],
        "proposals": [{"id": str(uuid4()), "client_id": proposal_id}, {"id": str(uuid4()), "client_id": project_id}, {"id": str(uuid4()), "client_id": domain_id}, {"id": str(uuid4()), "client_id": agreement_id}],
        "agreements": [{"id": str(uuid4()), "client_id": agreement_id, "status": "signed"}],
    }
    items = list_clients(q=None, client_status=None, limit=100, offset=0, _=None, gateway=gateway(data))["clients"]["items"]
    assert {item["id"]: item["proposal_only"] for item in items} == {proposal_id: True, project_id: False, domain_id: False, agreement_id: False}


def test_deleted_clients_and_documents_do_not_reappear_in_profile():
    client_id = uuid4()
    client = {"id": str(client_id), "name": "Test Client"}
    data = {"clients": [client], "invoices": [{"id": "deleted-invoice", "client_id": str(client_id), "deleted_at": "2026-10-08"}], "agreements": [{"id": "deleted-agreement", "client_id": str(client_id), "deleted_at": "2026-10-08"}]}
    profile = get_client_profile(client_id, None, gateway(data))["profile"]
    assert profile["invoices"] == [] and profile["agreements"] == []
    client["deleted_at"] = "2026-10-08"
    with pytest.raises(HTTPException) as exc:
        get_client_profile(client_id, None, gateway(data))
    assert exc.value.status_code == 404


def test_client_totals_preserve_each_currency_and_paginate_all_invoices():
    client_id = str(uuid4())
    invoices = [{"id": str(uuid4()), "client_id": client_id, "project_value": "1.25", "currency": "USD", "status": "paid"} for _ in range(501)]
    invoices.extend([
        {"id": str(uuid4()), "client_id": client_id, "project_value": "100", "currency": "LKR", "status": "sent"},
        {"id": str(uuid4()), "client_id": client_id, "project_value": "42.50", "currency": "GBP", "status": "sent"},
        {"id": str(uuid4()), "client_id": client_id, "project_value": "999", "currency": "GBP", "status": "void"},
    ])
    result = list_clients(q=None, client_status=None, limit=100, offset=0, _=None, gateway=gateway({"clients": [{"id": client_id, "name": "Example"}], "invoices": invoices}))["clients"]["items"][0]
    assert result["project_count"] == 503
    assert result["totals_by_currency"] == {"USD": 626.25, "LKR": 100.0, "GBP": 42.5}
    assert result["total_value"] == 100.0


def test_renewal_invoice_stays_in_profile_history_without_counting_as_another_project():
    client_id = str(uuid4())
    project = {
        "id": str(uuid4()), "client_id": client_id, "invoice_kind": "project",
        "project_value": "100000", "currency": "LKR", "status": "paid",
        "updated_at": "2026-10-08T10:00:00Z", "payments": [],
    }
    renewal = {
        "id": str(uuid4()), "client_id": client_id, "invoice_kind": "renewal",
        "project_value": "12000", "currency": "LKR", "status": "paid",
        "updated_at": "2026-10-09T10:00:00Z", "payments": [],
    }
    data = {
        "clients": [{"id": client_id, "name": "Renewal Client"}],
        "invoices": [project, renewal],
        "agreements": [],
    }

    summary = list_clients(q=None, client_status=None, limit=100, offset=0, _=None, gateway=gateway(data))["clients"]["items"][0]
    profile = get_client_profile(UUID(client_id), None, gateway(data))["profile"]

    assert summary["project_count"] == 1
    assert summary["total_value"] == 100000.0
    assert summary["totals_by_currency"] == {"LKR": 100000.0}
    assert summary["last_activity"] == renewal["updated_at"]
    assert {invoice["invoice_kind"] for invoice in profile["invoices"]} == {"project", "renewal"}
