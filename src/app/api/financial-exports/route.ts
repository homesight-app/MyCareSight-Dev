import { NextRequest, NextResponse } from 'next/server'
import { downloadFinancialDetail, downloadFinancialExport } from '@/lib/repositories/financial-exports'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const query = request.nextUrl.searchParams
  try {
    const result = query.has('batch') ? await downloadFinancialExport(query.get('batch')) :
      await downloadFinancialDetail({ dateFrom:query.get('from'), dateTo:query.get('to') })
    if (!result) return NextResponse.json({error:'Export unavailable.'},{status:404,headers:{'Cache-Control':'no-store'}})
    return new NextResponse(result.csv, { headers: {
      'Content-Type':'text/csv; charset=utf-8', 'Content-Disposition':`attachment; filename="${result.filename}"`,
      'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff',
    } })
  } catch {
    return NextResponse.json({error:'Unable to download the export. Check the period and your access.'},{status:400,headers:{'Cache-Control':'no-store'}})
  }
}
