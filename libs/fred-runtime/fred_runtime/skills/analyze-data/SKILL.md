---
name: analyze-data
description: Analyze supplied tables or accessible datasets with explicit metric definitions, missing-data checks and conclusions supported by computed results.
argument-hint: "[data or document] [question or metric]"
user-invocable: false
license: Apache-2.0
metadata:
  author: Fred contributors
  provenance: Original Fred procedure.
---

# Grounded data analysis

1. Identify the question, data source, population, period and unit of analysis
   from the request and conversation. Define the metric and comparison before
   calculating. Ask for missing data or a decision that blocks a useful result;
   state a reasonable non-blocking assumption so the user can correct it.

2. Read the actual data with the readers or query tools declared for this
   request. Follow their documented access rules for source discovery, schema
   inspection and scoped read-only queries. Choose a tool from its declared
   purpose and schema rather than inventing a function named after this skill.
   If no reader or query tool is available, work only from data visible in the
   conversation. For larger or inaccessible sources, request a usable excerpt
   or access and explain which computation remains unverified.

3. Check the fields needed for the question: row meaning, duplicate keys,
   missing or non-finite values, units and currencies, date coverage and any
   sample or result limits. Keep missing values distinct from zero. State any
   exclusion or conversion that affects the answer. For joins, check whether
   repeated keys multiply rows before trusting totals. Aggregate near the data
   when possible; use bounded samples for inspection rather than retrieving a
   whole large dataset into the conversation.

4. Use `manipulate_data` when available for calculations and small data
   transformations. Pass the needed values as `data_json` and use its result.
   Otherwise use another declared computation tool or show the arithmetic for
   small, complete inputs. For overall rates, sum matching numerators and
   denominators before dividing. Treat a zero denominator as undefined.

5. Validate the result against independent checks useful for this question:
   reconcile subgroup totals, inspect unexpected ranges, and spot-check a
   representative case. Separate observations from explanations. A difference
   or correlation alone does not establish a cause. Describe uncertainty from
   small samples, missing data or changing populations; do not manufacture
   statistical significance, confidence intervals or forecasts.

6. Answer the question directly in the user's requested language. Give the
   result with its units and period, the source's human-readable name, the
   metric definition and material limitations. Include a compact results table
   or an appropriate supported chart when helpful. Keep internal table aliases
   and irrelevant raw records out of the answer. If the evidence cannot answer
   the question, identify the missing input and the next useful check.
