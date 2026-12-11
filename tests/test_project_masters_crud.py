"""Round-trip tests for the project-scoped masters CRUD routes
(GET/POST/PUT/DELETE /api/projects/{project_id}/masters/{resource}).

Covers both a plain single-PK resource (results) and a composite-PK resource
(experiment-materials) that's routed through masters.py's dedicated
list/create/update/delete functions instead of the generic helpers.
"""


def _create_project(client, name="Test Project"):
    res = client.post("/api/projects", json={"name": name})
    assert res.status_code == 200, res.text
    return res.json()["project_id"]


def test_project_result_crud_round_trips_all_fields(client):
    project_id = _create_project(client)
    payload = {"dissimilar_material_flag": True, "gap_opening_mm": 1.1, "remarks": "proj result"}

    created = client.post(f"/api/projects/{project_id}/masters/results", json=payload)
    assert created.status_code == 201, created.text
    body = created.json()
    for key, value in payload.items():
        assert body[key] == value

    listed = client.get(f"/api/projects/{project_id}/masters/results")
    assert listed.status_code == 200
    assert len(listed.json()) == 1
    assert listed.json()[0]["dissimilar_material_flag"] is True

    updated = client.put(f"/api/projects/{project_id}/masters/results/{body['result_id']}", json={"gap_opening_mm": 5.5})
    assert updated.status_code == 200, updated.text
    assert updated.json()["gap_opening_mm"] == 5.5

    deleted = client.delete(f"/api/projects/{project_id}/masters/results/{body['result_id']}")
    assert deleted.status_code == 204
    assert client.get(f"/api/projects/{project_id}/masters/results").json() == []


def test_project_experiment_material_composite_pk_crud(client):
    project_id = _create_project(client)

    created = client.post(
        f"/api/projects/{project_id}/masters/experiment-materials",
        json={"material_role": "base", "remarks": "test"},
    )
    assert created.status_code == 201, created.text
    row = created.json()
    assert row["material_role"] == "base"
    composite_id = row["_id"]
    assert "~" in composite_id

    listed = client.get(f"/api/projects/{project_id}/masters/experiment-materials")
    assert listed.status_code == 200
    assert len(listed.json()) == 1

    updated = client.put(
        f"/api/projects/{project_id}/masters/experiment-materials/{composite_id}",
        json={"remarks": "updated"},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["remarks"] == "updated"

    deleted = client.delete(f"/api/projects/{project_id}/masters/experiment-materials/{composite_id}")
    assert deleted.status_code == 204
    assert client.get(f"/api/projects/{project_id}/masters/experiment-materials").json() == []


def test_unknown_resource_returns_404(client):
    project_id = _create_project(client)
    res = client.get(f"/api/projects/{project_id}/masters/not-a-real-resource")
    assert res.status_code == 404
