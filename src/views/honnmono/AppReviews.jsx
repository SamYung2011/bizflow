import React, { useEffect, useRef } from 'react'
import '../../../root-site/components/app-care-review.js'
import '../../../root-site/components/app-reviews.css'
import { ProductReviews } from '../../components/AppOrderReview.jsx'
import { supabase } from '../../lib/supabaseClient.js'
import { useT } from '../../i18n.jsx'

function CareReviews({ lang }) {
  const mount = useRef(null)
  useEffect(() => {
    const block = document.createElement("app-care-review")
    block.client = supabase
    block.lang = lang
    mount.current.append(block)
    return () => block.remove()
  }, [lang])
  return <div ref={mount} />
}

export default function AppReviews({ tab }) {
  const { lang } = useT()
  return <div className="app-reviews">
    {tab === "appRegistrations" ? <ProductReviews /> : <CareReviews lang={lang} />}
  </div>
}
