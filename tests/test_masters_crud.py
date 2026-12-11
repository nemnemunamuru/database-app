"""Round-trip tests for the generic masters CRUD routes.

These exist to catch the exact bug class fixed earlier: a column added via
raw ALTER TABLE but never declared on the SQLAlchemy model (or Pydantic
schema) gets silently dropped by the `hasattr(model, col)` / `__table__
.columns` based generic CRUD helpers in masters.py / projects.py, with no
error from the API. A broad round-trip test over every declared field catches
this the moment a new field is added to RESULT_FIELDS (frontend) without the
matching backend model/schema column.
"""


def test_result_crud_round_trips_all_fields(client):
    payload = {
        "oct_depth_mm": 1.23,
        "cross_section_depth_mm": 2.34,
        "spatter_flag": True,
        "spatter_severity": 3.0,
        "gap_opening_flag": True,
        "gap_opening_mm": 0.5,
        "crack_flag": False,
        "crack_severity": 0.0,
        "glass_contamination": True,
        "surface_contamination": False,
        "penetration_flag": True,
        "dissimilar_material_flag": True,
        "remarks": "test remarks",
    }

    created = client.post("/api/masters/results", json=payload)
    assert created.status_code == 201, created.text
    body = created.json()
    result_id = body["result_id"]
    for key, value in payload.items():
        assert body[key] == value, f"{key} did not round-trip on create: {body}"

    fetched = client.get(f"/api/masters/results/{result_id}")
    assert fetched.status_code == 200
    fetched_body = fetched.json()
    for key, value in payload.items():
        assert fetched_body[key] == value, f"{key} did not round-trip on GET: {fetched_body}"

    updated = client.put(f"/api/masters/results/{result_id}", json={"dissimilar_material_flag": False, "gap_opening_mm": 9.9})
    assert updated.status_code == 200, updated.text
    assert updated.json()["dissimilar_material_flag"] is False
    assert updated.json()["gap_opening_mm"] == 9.9


def test_result_list_includes_all_fields(client):
    client.post("/api/masters/results", json={"dissimilar_material_flag": True, "gap_opening_mm": 1.5})
    listed = client.get("/api/masters/results")
    assert listed.status_code == 200
    rows = listed.json()
    assert len(rows) == 1
    assert rows[0]["dissimilar_material_flag"] is True
    assert rows[0]["gap_opening_mm"] == 1.5


def test_experiment_detail_includes_result_fields(client):
    """The experiment /detail endpoint hand-builds the result dict rather than
    using the generic helpers — make sure it isn't missing the same fields."""
    result = client.post("/api/masters/results", json={"dissimilar_material_flag": True, "gap_opening_mm": 2.5})
    result_id = result.json()["result_id"]

    exp = client.post("/api/experiments/", json={"result_id": result_id})
    assert exp.status_code == 201, exp.text
    experiment_id = exp.json()["experiment_id"]

    detail = client.get(f"/api/experiments/{experiment_id}/detail")
    assert detail.status_code == 200
    detail_result = detail.json()["result"]
    assert detail_result["dissimilar_material_flag"] is True
    assert detail_result["gap_opening_mm"] == 2.5
