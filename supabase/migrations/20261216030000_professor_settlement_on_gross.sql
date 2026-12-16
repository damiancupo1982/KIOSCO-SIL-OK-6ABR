BEGIN;

CREATE OR REPLACE FUNCTION public.generate_professor_settlement(
  p_professor_id uuid, p_period_from date, p_period_to date, p_class_ids uuid[], p_user text, p_rates jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_settlement_id uuid;
  v_name text;
  v_total_gross numeric(12,2);
  v_total_commission numeric(12,2);
BEGIN
  IF p_period_to < p_period_from OR p_class_ids IS NULL OR coalesce(array_length(p_class_ids, 1), 0) = 0 THEN
    RAISE EXCEPTION 'invalid_settlement';
  END IF;
  SELECT name INTO v_name FROM public.professors WHERE id = p_professor_id;
  IF v_name IS NULL THEN RAISE EXCEPTION 'professor_not_found'; END IF;

  PERFORM 1 FROM public.professor_classes
  WHERE id = ANY(p_class_ids)
    AND professor_id = p_professor_id
    AND class_date BETWEEN p_period_from AND p_period_to
    AND collection_status <> 'anulada'
    AND settlement_status = 'pendiente'
  FOR UPDATE;
  IF (SELECT count(*) FROM public.professor_classes WHERE id = ANY(p_class_ids) AND professor_id = p_professor_id AND class_date BETWEEN p_period_from AND p_period_to AND collection_status <> 'anulada' AND settlement_status = 'pendiente') <> array_length(p_class_ids, 1) THEN
    RAISE EXCEPTION 'class_not_available';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.professor_classes
    WHERE id = ANY(p_class_ids)
      AND coalesce((p_rates ->> id::text)::numeric, commission_rate) NOT BETWEEN 0 AND 100
  ) THEN
    RAISE EXCEPTION 'invalid_commission_rate';
  END IF;

  UPDATE public.professor_classes
  SET commission_rate = round(coalesce((p_rates ->> id::text)::numeric, commission_rate), 2),
      commission_amount = round(gross_amount * round(coalesce((p_rates ->> id::text)::numeric, commission_rate), 2) / 100, 2)
  WHERE id = ANY(p_class_ids);

  SELECT coalesce(sum(gross_amount),0), coalesce(sum(commission_amount),0)
  INTO v_total_gross, v_total_commission
  FROM public.professor_classes WHERE id = ANY(p_class_ids);

  INSERT INTO public.professor_settlements(professor_id, professor_name, period_from, period_to, total_gross, total_commission, created_by)
  VALUES (p_professor_id, v_name, p_period_from, p_period_to, v_total_gross, v_total_commission, coalesce(p_user,''))
  RETURNING id INTO v_settlement_id;

  INSERT INTO public.professor_settlement_items(settlement_id, professor_class_id, gross_amount, commission_rate, commission_amount)
  SELECT v_settlement_id, id, gross_amount, commission_rate, commission_amount
  FROM public.professor_classes WHERE id = ANY(p_class_ids);

  UPDATE public.professor_classes SET settlement_status = 'liquidada', settlement_id = v_settlement_id, updated_at = now()
  WHERE id = ANY(p_class_ids);
  RETURN v_settlement_id;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_professor_settlement(uuid, date, date, uuid[], text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.generate_professor_settlement(uuid, date, date, uuid[], text, jsonb) TO anon, authenticated;

COMMIT;
