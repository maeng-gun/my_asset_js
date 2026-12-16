import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { TABLES } from '@/lib/supabase/tables'
import {
  getActiveParameterBundle,
  getAlmConfig,
  getParameterBundleForModels,
  getParameterSetDetail,
} from '@/lib/actions/db'
import {
  ParameterDomain,
  getDomainForParam,
} from '@/lib/engine/parameter-types'
import { runMarketParameterRefresh } from '@/lib/engine/market-estimator'

export async function POST(req: NextRequest) {
  try {
    let customLabel = ''
    let customNotes = ''
    let targetSetId: number | null = null
    let requestedDomain: ParameterDomain | null = null
    try {
      const body = (await req.json()) as {
        targetSetId?: number
        domain?: ParameterDomain
        versionLabel?: string
        notes?: string
      }
      if (
        typeof body?.targetSetId === 'number' &&
        Number.isInteger(body.targetSetId) &&
        body.targetSetId > 0
      ) {
        targetSetId = body.targetSetId
      }
      if (
        body?.domain === 'COMMON' ||
        body?.domain === 'REF' ||
        body?.domain === 'SAA' ||
        body?.domain === 'TAA'
      ) {
        requestedDomain = body.domain
      }
      customLabel = body?.versionLabel?.trim() || ''
      customNotes = body?.notes?.trim() || ''
    } catch {
      // Optional JSON body
    }

    const [activeBundle, almConfig] = await Promise.all([
      getActiveParameterBundle(),
      getAlmConfig(),
    ])

    const nowIso = new Date().toISOString()
    const todayStr = nowIso.slice(0, 10)
    const supabase = createAdminClient()

    if (targetSetId !== null) {
      const targetDetail = await getParameterSetDetail(targetSetId)
      if (!targetDetail) {
        return NextResponse.json(
          { success: false, error: `대상 파라미터 세트 #${targetSetId}를 찾을 수 없습니다.` },
          { status: 404 }
        )
      }
      if (targetDetail.set.status !== 'proposed' && targetDetail.set.status !== 'draft') {
        return NextResponse.json(
          {
            success: false,
            error: 'proposed 또는 draft 상태의 초안만 제자리 재산출할 수 있습니다.',
          },
          { status: 400 }
        )
      }

      const targetDomain = (targetDetail.set.domain || requestedDomain || 'COMMON') as ParameterDomain
      if (targetDomain === 'COMMON') {
        return NextResponse.json(
          {
            success: false,
            error:
              '4. 실행 파라미터(리밸런싱 밴드 · 11계좌 IPS · 솔버)는 외부 시장 자동 갱신 대상이 아닙니다. 수기 편집 후 저장해 주세요.',
          },
          { status: 400 }
        )
      }
      const targetBundle = await getParameterBundleForModels({ [targetDomain]: targetSetId })
      if (!targetBundle) {
        return NextResponse.json(
          { success: false, error: '활성 도메인 파라미터 번들을 조합할 수 없습니다.' },
          { status: 422 }
        )
      }

      const refreshResult = await runMarketParameterRefresh(targetBundle, almConfig)
      const domainPatches = refreshResult.patches.filter(
        (p) => getDomainForParam(p.param_group, p.param_key) === targetDomain
      )

      const patchMap = new Map<string, (typeof domainPatches)[number]>()
      for (const p of domainPatches) {
        patchMap.set(`${p.param_group}:${p.param_key}:${p.asset_scope}`, p)
      }

      const patchRows = domainPatches.map((p) => ({
        set_id: targetSetId,
        param_group: p.param_group,
        param_key: p.param_key,
        asset_scope: p.asset_scope,
        value_json: p.value_json,
        auto_proposed_json: p.auto_proposed_json,
        source_type: p.source_type,
        calc_rule: p.calc_rule,
        data_window: p.data_window,
        source_ref: p.source_ref,
        updated_at: nowIso,
      }))

      if (patchRows.length > 0) {
        const { error: upsertErr } = await supabase
          .from(TABLES.parameter_values)
          .upsert(patchRows, { onConflict: 'set_id,param_group,param_key,asset_scope' })
        if (upsertErr) {
          throw new Error(`[parameters/refresh:upsertValues] ${upsertErr.message}`)
        }
      }

      const { error: updSetErr } = await supabase
        .from(TABLES.parameter_sets)
        .update({
          as_of_date: todayStr,
          refresh_report: {
            sources: refreshResult.sources,
            refreshedAt: refreshResult.refreshedAt,
            summary: `${targetDomain} 도메인 ${domainPatches.length}건 재산출 (${refreshResult.summary})`,
          },
          updated_at: nowIso,
        })
        .eq('id', targetSetId)
      if (updSetErr) {
        throw new Error(`[parameters/refresh:updateSet] ${updSetErr.message}`)
      }

      let diffCount = domainPatches.length
      if (activeBundle) {
        const activeValMap = new Map<string, string>()
        for (const a of activeBundle.rawValues) {
          activeValMap.set(
            `${a.param_group}:${a.param_key}:${a.asset_scope}`,
            JSON.stringify(a.value_json)
          )
        }
        diffCount = 0
        for (const v of targetDetail.values) {
          const pk = `${v.param_group}:${v.param_key}:${v.asset_scope}`
          const nextJson = patchMap.get(pk)?.value_json ?? v.value_json
          if (JSON.stringify(nextJson) !== activeValMap.get(pk)) {
            diffCount++
          }
        }
      }

      return NextResponse.json({
        success: true,
        mode: 'updated',
        domain: targetDomain,
        setId: targetSetId,
        proposedSetId: targetSetId,
        updatedKeys: domainPatches.length,
        diffCount,
        sources: refreshResult.sources,
        refreshReport: {
          sources: refreshResult.sources,
          refreshedAt: refreshResult.refreshedAt,
          summary: `${targetDomain} 도메인 ${domainPatches.length}건 재산출`,
        },
      })
    }

    if (!activeBundle) {
      return NextResponse.json(
        {
          success: false,
          error:
            '현재 active 상태의 모델 파라미터 세트가 없어 자동 갱신을 수행할 수 없습니다. 초기 시드를 먼저 확인하세요.',
        },
        { status: 422 }
      )
    }

    const targetDomain: ParameterDomain = requestedDomain || 'SAA'
    if (targetDomain === 'COMMON') {
      return NextResponse.json(
        {
          success: false,
          error:
            '4. 실행 파라미터(리밸런싱 밴드 · 11계좌 IPS · 솔버)는 외부 시장 자동 갱신 대상이 아닙니다. [초안 복사]로 수기 편집해 주세요.',
        },
        { status: 400 }
      )
    }
    const baseDomainSet = activeBundle.domainSets[targetDomain]
    const refreshResult = await runMarketParameterRefresh(activeBundle, almConfig)
    const domainPatches = refreshResult.patches.filter(
      (p) => getDomainForParam(p.param_group, p.param_key) === targetDomain
    )

    const { data: maxVerRow } = await supabase
      .from(TABLES.parameter_sets)
      .select('domain_version')
      .eq('domain', targetDomain)
      .order('domain_version', { ascending: false })
      .limit(1)
      .maybeSingle()

    const nextDomainVersion = Number(maxVerRow?.domain_version || 0) + 1
    const defaultLabel = `${targetDomain} #${nextDomainVersion} (${todayStr} 자동갱신)`

    const { data: insertedSet, error: setErr } = await supabase
      .from(TABLES.parameter_sets)
      .insert({
        domain: targetDomain,
        domain_version: nextDomainVersion,
        version_label: customLabel || defaultLabel,
        as_of_date: todayStr,
        status: 'proposed',
        trigger_source: 'auto_refresh',
        base_set_id: baseDomainSet.id,
        notes:
          customNotes ||
          `${targetDomain} 도메인 ${domainPatches.length}건 자동 갱신 (${refreshResult.summary})`,
        refresh_report: {
          sources: refreshResult.sources,
          refreshedAt: refreshResult.refreshedAt,
          summary: refreshResult.summary,
        },
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select('id')
      .single()

    if (setErr || !insertedSet) {
      throw new Error(`[parameters/refresh:insertSet] ${setErr?.message || '세트 생성 실패'}`)
    }

    const newSetId = Number(insertedSet.id)
    const patchMap = new Map<string, (typeof domainPatches)[number]>()
    for (const p of domainPatches) {
      patchMap.set(`${p.param_group}:${p.param_key}:${p.asset_scope}`, p)
    }

    let diffCount = 0
    const baseDomainValues = activeBundle.rawValues.filter(
      (orig) => getDomainForParam(orig.param_group, orig.param_key) === targetDomain
    )
    const nextRows = baseDomainValues.map((orig) => {
      const patch = patchMap.get(`${orig.param_group}:${orig.param_key}:${orig.asset_scope}`)
      if (!patch) {
        return {
          set_id: newSetId,
          param_group: orig.param_group,
          param_key: orig.param_key,
          asset_scope: orig.asset_scope,
          value_json: orig.value_json,
          auto_proposed_json: orig.auto_proposed_json,
          source_type: orig.source_type,
          calc_rule: orig.calc_rule,
          data_window: orig.data_window,
          source_ref: orig.source_ref,
          updated_at: nowIso,
        }
      }
      if (JSON.stringify(orig.value_json) !== JSON.stringify(patch.value_json)) {
        diffCount++
      }
      return {
        set_id: newSetId,
        param_group: patch.param_group,
        param_key: patch.param_key,
        asset_scope: patch.asset_scope,
        value_json: patch.value_json,
        auto_proposed_json: patch.auto_proposed_json,
        source_type: patch.source_type,
        calc_rule: patch.calc_rule,
        data_window: patch.data_window,
        source_ref: patch.source_ref,
        updated_at: nowIso,
      }
    })

    if (nextRows.length > 0) {
      const { error: valErr } = await supabase.from(TABLES.parameter_values).insert(nextRows)
      if (valErr) {
        throw new Error(`[parameters/refresh:insertValues] ${valErr.message}`)
      }
    }

    return NextResponse.json({
      success: true,
      mode: 'created',
      domain: targetDomain,
      domainVersion: nextDomainVersion,
      setId: newSetId,
      proposedSetId: newSetId,
      updatedKeys: domainPatches.length,
      diffCount,
      sources: refreshResult.sources,
      refreshReport: {
        sources: refreshResult.sources,
        refreshedAt: refreshResult.refreshedAt,
        summary: refreshResult.summary,
      },
    })
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Parameter refresh error'
    console.error('[API /api/portfolio/parameters/refresh] Error:', err)
    return NextResponse.json({ success: false, error: message }, { status: 500 })
  }
}
