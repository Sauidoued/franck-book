'use strict';

const fsp = require('fs/promises');
const { PDFDocument } = require('pdf-lib');

/**
 * Assemble des captures JPEG en un PDF : une image pleine page par page.
 * Chaque page du PDF reprend les dimensions d'origine du document.
 */
async function buildPdfFromImages({ images, outputPath, pageWidth, pageHeight, metadata = {} }) {
  const pdf = await PDFDocument.create();
  const now = new Date();

  pdf.setTitle(metadata.title || 'Document Scribd');
  if (metadata.author) pdf.setAuthor(metadata.author);
  pdf.setSubject(metadata.subject || 'Document capturé depuis Scribd');
  pdf.setCreator('Franck Book');
  pdf.setProducer('Franck Book (pdf-lib)');
  pdf.setCreationDate(now);
  pdf.setModificationDate(now);
  pdf.setLanguage('fr-FR');

  const pageSize = [pageWidth, pageHeight];

  for (const imagePath of images) {
    const bytes = await fsp.readFile(imagePath);
    const image = await pdf.embedJpg(bytes);
    const page = pdf.addPage(pageSize);
    page.drawImage(image, {
      x: 0,
      y: 0,
      width: pageWidth,
      height: pageHeight,
    });
  }

  const pdfBytes = await pdf.save({
    useObjectStreams: true,
    addDefaultPage: false,
  });

  await fsp.writeFile(outputPath, pdfBytes);

  return { bytes: pdfBytes.length, pages: pdf.getPageCount(), widthPt: pageWidth, heightPt: pageHeight };
}

module.exports = { buildPdfFromImages };
