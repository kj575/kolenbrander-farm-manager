#!/usr/bin/env bash
# Usage: PGPORT=5433 PGHOST=/tmp ./supabase/tests/run.sh   (plain PostgreSQL 15+)
set -euo pipefail
cd "$(dirname "$0")/.."
DB=kolenbrander_test
psql -U postgres -q -c "drop database if exists $DB" -c "create database $DB"
P="psql -U postgres -d $DB -v ON_ERROR_STOP=1 -q"
$P -f tests/00_supabase_stubs.sql
for f in migrations/*.sql; do $P -f "$f" >/dev/null; done
$P -f seed.sql >/dev/null
$P -f tests/10_behaviour_tests.sql
echo "ALL DATABASE TESTS PASSED"
