"""Static regression tests for the checked-in Supabase security sources."""

from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]


def _read(relative_path: str) -> str:
    return (ROOT / relative_path).read_text(encoding="utf-8")


def test_telemetry_policies_do_not_expose_unowned_rows():
    paths = [
        "backend/schemas/supabase_full_setup.sql",
        "frontend/lib/supabase/migrations/admin_schema.sql",
        "frontend/lib/supabase/migrations/schema.sql",
        "frontend/lib/supabase/migrations/20261118_fix_rls_security_advisor.sql",
    ]
    for path in paths:
        assert "OR user_id IS NULL" not in _read(path), path


def test_vector_functions_are_service_role_only():
    for path in [
        "backend/schemas/supabase_full_setup.sql",
        "backend/schemas/supabase_vector_setup.sql",
    ]:
        sql = _read(path)
        assert "GRANT EXECUTE ON FUNCTION match_documents TO service_role" in sql
        assert "GRANT EXECUTE ON FUNCTION delete_documents TO service_role" in sql
        assert "GRANT EXECUTE ON FUNCTION match_documents TO authenticated" not in sql
        assert "GRANT EXECUTE ON FUNCTION delete_documents TO authenticated" not in sql


def test_users_cannot_promote_documents_to_global():
    for path in [
        "backend/schemas/supabase_full_setup.sql",
        "frontend/lib/supabase/migrations/admin_schema.sql",
        "frontend/lib/supabase/migrations/20261118_fix_rls_security_advisor.sql",
    ]:
        assert "user_id = auth.uid() AND COALESCE(is_global, false) = false" in _read(path), path
