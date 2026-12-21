-- Bind a DuckDB-readable .json.gz path or glob as the single parameter.
-- The archive can replay requests. Identify a span by its trace ID and span ID.
WITH expanded AS (
  SELECT resource, span
  FROM read_json(?, columns = {resourceSpans: 'JSON[]'}),
       unnest(resourceSpans) AS resources(resource),
       unnest(json_extract(resource, '$.scopeSpans[*]')) AS scopes(scope),
       unnest(json_extract(scope, '$.spans[*]')) AS spans(span)
)
SELECT DISTINCT ON (trace_id, span_id)
  span->>'traceId' AS trace_id,
  span->>'spanId' AS span_id,
  nullif(span->>'parentSpanId', '') AS parent_id,
  (SELECT attribute->'value'->>'stringValue'
   FROM unnest(json_extract(resource, '$.resource.attributes[*]')) AS attributes(attribute)
   WHERE attribute->>'key' = 'service.name') AS service,
  span->>'name' AS operation,
  ((span->>'endTimeUnixNano')::BIGINT - (span->>'startTimeUnixNano')::BIGINT) / 1e6 AS duration_ms
FROM expanded
ORDER BY trace_id, span_id, (span->>'endTimeUnixNano')::BIGINT DESC;
