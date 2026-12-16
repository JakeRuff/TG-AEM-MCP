# Experience Fragments, properties and Adobe Target

An Experience Fragment is a page that holds variations. Each variation is a page built on a variation template, so everything in authoring.md works on it. Fragments live under /content/experience-fragments.

## Create a fragment or a variation

1. Find the variation template: aem_find templates on the site's /conf path. Its name usually starts with experience-fragment.
2. aem_write create_xf with parent, title and template.
   - parent is a folder: creates the fragment and its master variation.
   - parent is an existing fragment: adds one more variation. Use this for the B side of a test.
3. After approval, aem_apply. Then aem_inventory on the new variation and build it with aem_write add like any page.

The preview refuses a template that is not a variation template, and warns when the variation type is not web.

## Read and change properties

aem_read with view properties works on pages, fragments and variations. For a fragment it lists its variations. For a fragment or variation it shows the Adobe Target settings inherited from the fragment or its folders.

aem_write properties with page and set changes them, for example {"jcr:title":"Spring hero B","cq:tags":["site:campaign/spring"]}. The preview shows before and after. Properties AEM or the template owns (template, variation type, replication status) are refused. A name that is not in the page's properties dialog is stored but flagged: check the spelling.

## Export a variation to Adobe Target

This uses AEM's own Export to Adobe Target. It must be enabled in the plugin options and the user must ask for it.

1. aem_read view properties on the variation. It must be a web variation, and target must show a cloud configuration. If target is null, see the next section.
2. Publish first when visitors will see the offer: an offer references the fragment's pages and assets on the public site. That is a separate approved step (aem_write publish).
3. aem_write export_target with page set to the variation. Read the warnings in the preview.
4. After approval, aem_apply. AEM pushes the offer to Target.
5. Confirm the offer in Target before building an activity on it. Target can take up to ten minutes to list it. Use the offer Target lists, never a guessed ID.
6. After later content changes, export again with options {"action":"update"}. options {"action":"delete"} removes the offer.

## Give a fragment its Adobe Target settings

A fragment exports only when it, or a folder above it, carries the Adobe Target cloud configuration. For a fragment that has none:

1. Find a fragment in the same site that already exports: aem_read view properties shows its target settings.
2. aem_write properties with page set to the new fragment (not a variation) and options {"targetFrom":"<the fragment that works>"}. The preview lists the exact properties it copies. Nothing is invented: the names and values are the ones AEM stored on the working fragment.
3. After approval, aem_apply, then read the properties again and continue with the export.

If no fragment in the site exports yet, the first configuration is made in AEM: the fragment's or folder's properties, Cloud Services tab. A folder's own settings are also changed there.

Building the activity, audiences and goals happens in Target and Analytics with their own tools. Hand over the variation path, the offer name as Target lists it and the receipt ID.
