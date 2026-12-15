-- Remove legacy analysis output from owner-only free-form descriptions.
-- Structured color/features/keywords remain in item_private_details for matching.
begin;

update public.item_private_details
set description = btrim(left(description, position('[물건 분석]' in description) - 1))
where position('[물건 분석]' in description) > 0;

commit;
