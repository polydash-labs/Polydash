'use client'

import Link from 'next/link'
import { motion } from 'framer-motion'
import { ArrowUpRight } from 'lucide-react'
import { PRODUCTS, type Product } from '../../lib/site-data'

function ProductCard({ product, index }: { product: Product; index: number }) {
  const Icon = product.icon
  const inner = (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: 'easeOut', delay: 0.1 + (index % 3) * 0.06 }}
      className="group relative h-full rounded-xl border border-white/10 bg-[#111111] p-4 sm:p-5 transition-all duration-300 hover:border-polydash-green/50 hover:shadow-[0_10px_30px_-14px_rgba(0,230,118,0.35)]"
    >
      <div className="flex items-start justify-between">
        <span className="h-9 w-9 rounded-lg bg-polydash-green/10 flex items-center justify-center">
          <Icon className="h-[18px] w-[18px] text-polydash-green" />
        </span>
        <ArrowUpRight className="h-4 w-4 text-white/40 group-hover:text-polydash-green transition-colors" />
      </div>
      <h3 className="mt-4 text-[15px] font-semibold tracking-tight text-white">{product.name}</h3>
      <p className="mt-1 text-[13px] leading-relaxed text-white/60">{product.description}</p>
    </motion.div>
  )

  if (product.external) {
    return (
      <a href={product.href} target="_blank" rel="noopener noreferrer" className="block h-full">
        {inner}
      </a>
    )
  }
  return (
    <Link href={product.href} className="block h-full">
      {inner}
    </Link>
  )
}

export default function PdProducts() {
  return (
    <section id="products" className="bg-[#0A0A0A] scroll-mt-20">
      <div className="mx-auto max-w-container px-5 sm:px-8 pt-10 sm:pt-14 pb-12 sm:pb-16">
        <div className="grid lg:grid-cols-2 gap-8 lg:gap-16 items-end mb-12 sm:mb-16">
          <div>
            <span className="inline-block text-xs font-semibold tracking-[0.18em] text-polydash-green uppercase mb-4">
              Products
            </span>
            <h2 className="text-display-sm font-semibold text-white">
              Infrastructure first. Launches on top.
            </h2>
          </div>
          <div className="lg:pb-2">
            <p className="text-base text-white/60 leading-relaxed">
              AI infrastructure is the base layer — an AI launchpad runs on it, and token and NFT
              launches sit underneath. Everything on Robinhood Chain.
            </p>
            <Link
              href="/about"
              className="mt-5 inline-flex items-center gap-1.5 text-sm font-medium text-white hover:text-polydash-green transition-colors"
            >
              How the ecosystem works
              <ArrowUpRight className="h-4 w-4" />
            </Link>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4 sm:gap-5">
          {PRODUCTS.map((product, i) => (
            <ProductCard key={product.name} product={product} index={i} />
          ))}
        </div>
      </div>
    </section>
  )
}
