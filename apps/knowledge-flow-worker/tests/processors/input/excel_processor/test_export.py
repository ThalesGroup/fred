# Copyright Thales 2025
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""
Niveau 3bis — tests de l'export (sommaire Markdown + extraits + tables.json).

Deux sources :
  • `demo_run` (skippé sans LibreOffice) — export du classeur de démo complet ;
  • `run_export` — conversion hors-ligne de petits classeurs via le point
    d'entrée public `convert_file_to_markdown`.

Contrat cible : les artefacts sont écrits DIRECTEMENT sous `output_dir`
(`output.md`, `<fmt>/<table>.<fmt>`, `tables.json`), sans sous-dossier `<stem>/`.
"""

from __future__ import annotations

import datetime as dt
import io
import json
import os

import pandas as pd
import pytest

from knowledge_flow_worker.core.processors.input.excel_processor.excel_processor import ExcelProcessor


# ========================================================================== #
# Export du classeur de démo (intégration, via demo_run)
# ========================================================================== #
@pytest.mark.integration
@pytest.mark.integration_standalone
def test_markdown_summary_written(demo_run):
    md = os.path.join(demo_run.output_dir, "output.md")
    assert os.path.exists(md)
    with open(md, encoding="utf-8") as f:
        content = f.read()
    assert content.startswith("# Extraction summary")
    # chaque feuille apparaît comme section
    for name in ["Synthèse", "Typage", "Brouillon"]:
        assert f"## Sheet: {name}" in content


@pytest.mark.integration
@pytest.mark.integration_standalone
def test_one_csv_per_non_empty_table(demo_run):
    csv_dir = os.path.join(demo_run.output_dir, "csv")
    files = sorted(os.listdir(csv_dir))
    # 17 tableaux, tous non vides → 17 CSV
    assert len(files) == 17
    assert all(f.endswith(".csv") for f in files)


@pytest.mark.integration
@pytest.mark.integration_standalone
def test_csv_filenames_are_sanitized(demo_run):
    csv_dir = os.path.join(demo_run.output_dir, "csv")
    files = os.listdir(csv_dir)
    # « Séparateur 80%.t1 » → nom de fichier nettoyé : accents repliés en ASCII,
    # espace et % remplacés (pas d'espace ni de %).
    assert "Separateur_80_.t1.csv" in files


@pytest.mark.integration
@pytest.mark.integration_standalone
def test_csv_roundtrip_typage(demo_run):
    csv_dir = os.path.join(demo_run.output_dir, "csv")
    df = pd.read_csv(os.path.join(csv_dir, "Typage.t1.csv"), sep=";", dtype=str)
    assert list(df.columns) == [
        "Produit",
        "Prix",
        "Remise",
        "Quantité",
        "Disponible",
        "Date_MAJ",
        "Code_Postal",
        "Téléphone",
    ]
    assert len(df) == 3
    # les zéros de tête de l'identifiant ont survécu à l'aller-retour CSV
    assert df["Code_Postal"].iloc[0] == "01000"


@pytest.mark.integration
@pytest.mark.integration_standalone
def test_markdown_references_csv_links(demo_run):
    md = os.path.join(demo_run.output_dir, "output.md")
    with open(md, encoding="utf-8") as f:
        content = f.read()
    assert "(csv/Typage.t1.csv)" in content


@pytest.mark.integration
@pytest.mark.integration_standalone
def test_tables_json_lists_every_non_empty_table(demo_run):
    with open(os.path.join(demo_run.output_dir, "tables.json"), encoding="utf-8") as f:
        entries = json.load(f)
    # une entrée par tableau non vide (= 1 CSV chacun)
    assert len(entries) == 17
    # chaque entrée référence un extrait réellement écrit
    for entry in entries:
        assert set(entry) >= {"table_id", "sheet", "range", "format", "path", "row_count", "columns"}
        assert os.path.isfile(os.path.join(demo_run.output_dir, entry["path"]))
    # le schéma « Typage » est repris dans le sidecar
    typage = next(e for e in entries if e["table_id"] == "Typage.t1")
    assert [c["name"] for c in typage["columns"]] == [
        "Produit",
        "Prix",
        "Remise",
        "Quantité",
        "Disponible",
        "Date_MAJ",
        "Code_Postal",
        "Téléphone",
    ]


# ========================================================================== #
# Conversion hors-ligne de petits classeurs (via run_export)
# ========================================================================== #
def test_convert_writes_output_md(run_export):
    r = run_export(
        [
            {
                "name": "S",
                "cells": {"A1": "h", "B1": "g", "A2": 1, "B2": 2, "A3": 3, "B3": 4},
            }
        ]
    )
    md = r.output_dir / "output.md"
    assert md.is_file()
    assert md.read_text(encoding="utf-8").startswith("# Extraction summary")
    assert r.result["md_file"].endswith("output.md")


def test_multiline_residual_stays_in_one_bullet(run_export):
    # Un résidu multi-ligne dont une ligne commence par « - » ouvrait une puce
    # supplémentaire dans output.md. Attendu : une seule puce par résidu, les
    # retours à la ligne de la cellule conservés (saut de ligne dur Markdown).
    r = run_export(
        [
            {
                "name": "S",
                "cells": {"A1": "h1", "B1": "h2", "A2": 1, "B2": 2, "A5": "Organizations\n- all –"},
            }
        ],
        extract_format="csv",
    )
    content = (r.output_dir / "output.md").read_text(encoding="utf-8")
    residual_block = content.split("Unextracted residuals (1):\n")[1]
    assert residual_block.rstrip("\n") == '- range="A5:A5"  type=isolated_cell  value="  \n  Organizations  \n  \\- all –"'
    # une seule puce dans tout le bloc résidus
    assert [line for line in residual_block.splitlines() if line.startswith("- ")] == [residual_block.splitlines()[0]]


def test_empty_sheet_is_named_as_empty_in_output_md(run_export):
    # Une feuille vide (ou seulement décorée) ne doit ni faire échouer la
    # conversion, ni disparaître du sommaire : elle est nommée et signalée vide.
    r = run_export(
        [
            {"name": "Data", "cells": {"A1": "h", "B1": "g", "A2": 1, "B2": 2}},
            {"name": "Feuil2"},
            {"name": "Deco", "number_formats": {"C3": "0.00"}, "merges": ["A1:D1"]},
        ],
        extract_format="csv",
    )
    content = (r.output_dir / "output.md").read_text(encoding="utf-8")
    for name in ("Feuil2", "Deco"):
        assert f"## Sheet: {name}  (visible, empty)" in content
    assert content.count("No data — sheet holds no value (blank, or formatting only).") == 2
    # la feuille porteuse de données reste traitée normalement
    assert "## Sheet: Data  (visible, coverage=100%)" in content
    entries = json.loads((r.output_dir / "tables.json").read_text(encoding="utf-8"))
    assert [e["sheet"] for e in entries] == ["Data"]


def test_tables_json_matches_csv_files(run_export):
    r = run_export(
        [
            {
                "name": "Vide",
                "cells": {"A1": "h1", "B1": "h2", "A2": None, "B2": None, "A3": "garde", "B3": "moi"},
            }
        ],
        extract_format="csv",
    )
    entries = json.loads((r.output_dir / "tables.json").read_text(encoding="utf-8"))
    csv_dir = r.output_dir / "csv"
    written = sorted(p.name for p in csv_dir.iterdir()) if csv_dir.is_dir() else []
    # exactement un CSV par entrée du catalogue : aucun extrait pour une table vide
    assert len(written) == len(entries)
    for entry in entries:
        assert (r.output_dir / entry["path"]).is_file()


def test_tables_json_entry_shape(run_export):
    r = run_export(
        [
            {
                "name": "Data",
                "cells": {"A1": "Produit", "B1": "Prix", "A2": "Pomme", "B2": 10, "A3": "Poire", "B3": 20},
            }
        ],
        extract_format="csv",
    )
    entries = json.loads((r.output_dir / "tables.json").read_text(encoding="utf-8"))
    assert len(entries) == 1
    entry = entries[0]
    assert entry["format"] == "csv"
    assert entry["path"] == "csv/Data.t1.csv"
    assert entry["row_count"] == 2
    assert [c["name"] for c in entry["columns"]] == ["Produit", "Prix"]
    # dtype repris du vocabulaire tabulaire plateforme
    assert {c["dtype"] for c in entry["columns"]} <= {"string", "integer", "float", "boolean", "datetime", "unknown"}


# --------------------------------------------------------------------------- #
# Export au format parquet (extract_format="parquet")
# --------------------------------------------------------------------------- #
def _read_stored_parquet(object_key: str) -> pd.DataFrame:
    """Read back a Parquet artifact uploaded to the tabular store by its key."""
    from knowledge_flow_worker.application_context import ApplicationContext

    store = ApplicationContext.get_instance().get_content_store()
    data = store.get_output_artifact(object_key)
    return pd.read_parquet(io.BytesIO(data))


def test_parquet_export_uploads_and_leaves_no_local_copy(run_export):
    # Mode ingestion + Parquet : l'extrait part dans le tabular store, aucune
    # copie locale ne subsiste sous output_dir (pas de duplication dans le bucket
    # de contenu documentaire lors de save_output).
    r = run_export(
        [
            {
                "name": "Data",
                "cells": {"A1": "Produit", "B1": "Prix", "A2": "Pomme", "B2": 10, "A3": "Poire", "B3": 20},
            }
        ],
        extract_format="parquet",
    )
    # output_dir ne contient plus que le preview + le sidecar
    assert not (r.output_dir / "parquet").exists()
    assert not (r.output_dir / "csv").is_dir()
    assert sorted(p.name for p in r.output_dir.iterdir()) == ["output.md", "tables.json"]

    # le contenu Parquet vit désormais dans le tabular store, sous object_key
    entries = json.loads((r.output_dir / "tables.json").read_text(encoding="utf-8"))
    df = _read_stored_parquet(entries[0]["object_key"])
    assert list(df.columns) == ["Produit", "Prix"]
    assert len(df) == 2


def test_parquet_export_mixed_type_column(run_export):
    # colonne object mêlant nombres et texte (59, 99, "CTRL") : l'écriture parquet
    # ne doit pas planter (cast en `string`), et la valeur survit à l'aller-retour.
    r = run_export(
        [
            {
                "name": "Mix",
                "cells": {"A1": "Code", "B1": "Libellé", "A2": 59, "B2": "a", "A3": 99, "B3": "b", "A4": "CTRL", "B4": "c"},
            }
        ],
        extract_format="parquet",
        coerce_types=False,
    )
    entries = json.loads((r.output_dir / "tables.json").read_text(encoding="utf-8"))
    df = _read_stored_parquet(entries[0]["object_key"])
    assert df["Code"].astype(str).tolist() == ["59", "99", "CTRL"]


@pytest.mark.parametrize("coerce_types", [True, False])
@pytest.mark.parametrize("text_first", [True, False])
def test_parquet_category_metadata_matches_exported_mixed_values(run_export, coerce_types, text_first):
    values = [1] * 8 + ["N/A"] * 2
    if text_first:
        values.reverse()
    values.append(None)
    cells = {"A1": "Code", "B1": "Row"}
    for row, value in enumerate(values, start=2):
        cells[f"A{row}"] = value
        cells[f"B{row}"] = row

    result = run_export([{"name": "Mixed", "cells": cells}], extract_format="parquet", coerce_types=coerce_types)
    entries = json.loads((result.output_dir / "tables.json").read_text(encoding="utf-8"))
    assert len(entries) == 1
    stored = _read_stored_parquet(entries[0]["object_key"])
    assert stored["Code"].isna().sum() == 1
    stored_values = sorted(stored["Code"].dropna().unique().tolist())
    assert stored_values == ["1", "N/A"]
    column = next(column for column in entries[0]["columns"] if column["name"] == "Code")
    assert column == {
        "name": "Code",
        "dtype": "string",
        "is_categorical": True,
    }


def test_parquet_export_preserves_native_excel_booleans(run_export):
    r = run_export(
        [
            {
                "name": "Flags",
                "cells": {
                    "A1": "Actif",
                    "B1": "Nom",
                    "A2": True,
                    "B2": "a",
                    "A3": False,
                    "B3": "b",
                    "B4": "c",
                },
            }
        ],
        extract_format="parquet",
    )
    entries = json.loads((r.output_dir / "tables.json").read_text(encoding="utf-8"))
    assert entries[0]["columns"][0] == {"name": "Actif", "dtype": "boolean"}
    df = _read_stored_parquet(entries[0]["object_key"])
    assert pd.api.types.is_bool_dtype(df["Actif"])
    assert bool(df["Actif"].iloc[0])
    assert not bool(df["Actif"].iloc[1])
    assert pd.isna(df["Actif"].iloc[2])


@pytest.mark.parametrize(
    "values",
    [
        [dt.datetime(2026, 10, 1, 14, 30), None, dt.datetime(2026, 11, 2, 9)],
        ["2026-10-01 14:30:00", None, "2026-11-02 09:00:00"],
        [dt.date(2026, 10, 1), None, "2026-11-02"],
        ["2026-10-01T14:30:00+02:00", None, "2026-11-02T09:00:00+02:00"],
    ],
)
def test_parquet_export_keeps_dates_queryable_and_out_of_categories(run_export, values):
    cells = {"A1": "Date", "B1": "Row"}
    for row, value in enumerate(values, start=2):
        cells[f"A{row}"] = value
        cells[f"B{row}"] = row
    result = run_export([{"name": "Dates", "cells": cells}], extract_format="parquet")
    entry = json.loads((result.output_dir / "tables.json").read_text(encoding="utf-8"))[0]
    assert entry["columns"][0] == {"name": "Date", "dtype": "datetime"}
    stored = _read_stored_parquet(entry["object_key"])
    assert pd.api.types.is_datetime64_any_dtype(stored["Date"])
    assert stored["Date"].isna().tolist() == [False, True, False]
    assert stored["Date"].iloc[0] == pd.Timestamp(values[0])
    assert stored["Date"].iloc[2] == pd.Timestamp(values[2])
    if isinstance(stored["Date"].dtype, pd.DatetimeTZDtype):
        assert stored["Date"].iloc[0].utcoffset() == dt.timedelta(hours=2)


@pytest.mark.parametrize(
    "values",
    [
        ["2026-10-01", "2026-10-02", "2026-10-03", "pending"],
        [dt.datetime(2026, 10, 1), "pending", "2026-10-03"],
        ["01/03/2024", "15/06/2024", "31/12/2023"],
    ],
)
def test_parquet_export_does_not_erase_invalid_or_guess_ambiguous_dates(run_export, values):
    cells = {"A1": "Date", "B1": "Row"}
    for row, value in enumerate(values, start=2):
        cells[f"A{row}"] = value
        cells[f"B{row}"] = row
    result = run_export([{"name": "Dates", "cells": cells}], extract_format="parquet")
    entry = json.loads((result.output_dir / "tables.json").read_text(encoding="utf-8"))[0]
    assert entry["columns"][0]["dtype"] == "string"
    stored = _read_stored_parquet(entry["object_key"])
    assert stored["Date"].tolist() == [str(value) for value in values]


def test_parquet_export_respects_disabled_date_coercion(run_export):
    result = run_export(
        [{"name": "Dates", "cells": {"A1": "Date", "B1": "Row", "A2": "2026-10-01", "B2": 1, "A3": "2026-11-02", "B3": 2}}],
        extract_format="parquet",
        coerce_types=False,
    )
    entry = json.loads((result.output_dir / "tables.json").read_text(encoding="utf-8"))[0]
    assert entry["columns"][0]["dtype"] == "string"
    stored = _read_stored_parquet(entry["object_key"])
    assert stored["Date"].tolist() == ["2026-10-01", "2026-11-02"]


def test_excel_catalog_marks_only_categorical_string_columns(run_export):
    cells = {"A1": "Status", "B1": "Reference", "C1": "Row", "D1": "Disponible", "E1": "Score"}
    for index in range(20):
        row = index + 2
        if index < 10:
            cells[f"A{row}"] = ["RED", "GREEN", "BLUE"][index % 3]
            cells[f"D{row}"] = ["oui", "non"][index % 2]
        cells[f"B{row}"] = f"ref-{index}"
        cells[f"C{row}"] = index
        cells[f"E{row}"] = index / 4 - 2.5

    r = run_export([{"name": "Flags", "cells": cells}], extract_format="parquet")
    entries = json.loads((r.output_dir / "tables.json").read_text(encoding="utf-8"))
    assert len(entries) == 1
    assert entries[0]["row_count"] == 20
    columns = {column["name"]: column for column in entries[0]["columns"]}
    assert columns["Status"]["is_categorical"] is True
    assert "has_two_values" not in columns["Status"]
    assert "sample_values" not in columns["Status"]
    assert columns["Disponible"]["dtype"] == "string"
    assert "has_two_values" not in columns["Disponible"]
    assert "sample_values" not in columns["Disponible"]
    assert columns["Reference"]["is_categorical"] is False
    assert "has_two_values" not in columns["Reference"]
    assert "sample_values" not in columns["Reference"]
    assert "is_categorical" not in columns["Row"]
    assert "has_two_values" not in columns["Row"]
    assert "min_value" not in columns["Row"]
    assert "max_value" not in columns["Row"]
    assert columns["Score"]["dtype"] == "float"
    assert "min_value" not in columns["Score"]
    assert "max_value" not in columns["Score"]


def test_parquet_markdown_shows_object_key_not_link(run_export):
    r = run_export(
        [
            {
                "name": "Data",
                "cells": {"A1": "h", "A2": "v1", "A3": "v2", "B1": "g", "B2": 1, "B3": 2},
            }
        ],
        extract_format="parquet",
    )
    content = (r.output_dir / "output.md").read_text(encoding="utf-8")
    entries = json.loads((r.output_dir / "tables.json").read_text(encoding="utf-8"))
    object_key = entries[0]["object_key"]
    # seul le NOM du fichier parquet est présent EN CLAIR (basename)
    assert f'parquet="{os.path.basename(object_key)}"' in content
    # le préfixe de stockage interne (tabular/datasets/<uid>/<rev>/) n'est PAS exposé
    assert "tabular/datasets/" not in content
    assert object_key not in content
    # ce n'est pas non plus un lien markdown de redirection
    assert "[PARQUET]" not in content
    assert "[CSV]" not in content
    assert f"]({object_key})" not in content
    # et l'alias SQL reste exposé
    assert 'query_alias="' in content


def test_invalid_extract_format_raises(run_export):
    with pytest.raises(ValueError):
        run_export([{"name": "S", "cells": {"A1": 1}}], extract_format="json")


def test_check_file_validity_and_metadata(tmp_path):
    # petit bout de contrat processeur : validité + métadonnées légères
    from pathlib import Path

    from openpyxl import Workbook

    path = tmp_path / "book.xlsx"
    wb = Workbook()
    wb.active.title = "S1"
    wb.create_sheet("S2")
    wb.save(str(path))

    proc = ExcelProcessor()
    assert proc.check_file_validity(Path(path)) is True
    assert proc.check_file_validity(tmp_path / "missing.xlsx") is False
    meta = proc.extract_file_metadata(Path(path))
    assert meta["extras"]["excel.sheet_count"] == 2
    assert meta["extras"]["excel.sheet_names"] == ["S1", "S2"]
